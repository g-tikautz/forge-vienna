import json
import logging
import os
from pathlib import Path

from dotenv import load_dotenv
from livekit.agents import Agent, AgentServer, AgentSession, JobContext, ToolError, cli, function_tool
from livekit.plugins import mazed
from mcp import ClientSession
from mcp.client.streamable_http import create_mcp_http_client, streamable_http_client

load_dotenv(Path(__file__).resolve().parent / ".env.local")

logger = logging.getLogger("forge-meeting-agent")

# Forge's MCP endpoint (`t3 mcp url`) and a bot token from `t3 mcp token --label meeting-agent`.
FORGE_MCP_URL = os.environ.get("FORGE_MCP_URL", "")
FORGE_MCP_TOKEN = os.environ.get("FORGE_MCP_TOKEN", "")
FORGE_PROJECT_ID = os.environ.get("FORGE_PROJECT_ID", "")
FORGE_BASE_BRANCH = os.environ.get("FORGE_BASE_BRANCH", "main")
FORGE_PROVIDER = os.environ.get("FORGE_PROVIDER", "claudeAgent")
FORGE_MODEL = os.environ.get("FORGE_MODEL", "claude-sonnet-5-5")
# Percept-1 hears one participant; the invite links from meeting.py name the client "client".
CLIENT_IDENTITY = os.environ.get("FORGE_CLIENT_IDENTITY") or None

INSTRUCTIONS = (
    "You are Forge, a meeting assistant on a live call with a client and developers. "
    "Listen to the discussion and look at the shared screen when it is relevant. "
    "When someone describes a concrete change or asks you to track an action item, call create_task "
    "with a clear, self-contained task a coding agent could act on without hearing the call. "
    "When asked to summarize, or when the meeting wraps up, call write_summary. "
    "Keep spoken replies to one or two short sentences."
)


def meeting_request(title: str, notes: list[str], task: str) -> str:
    """The request format the client view parses; see demo/sample-request.md."""
    bullets = "\n".join(f"- {note.strip()}" for note in notes if note.strip())
    return (
        f"{title.strip()}\n\n## Meeting summary\n\n{bullets}\n\n## Task\n\n{task.strip()}\n\n"
        "<!-- forge:meeting source=voice -->\n"
    )


async def launch_forge_thread(title: str, message: str) -> str:
    """Starts a Forge thread in its own worktree, so parallel agents never edit the same files."""
    if not (FORGE_MCP_URL and FORGE_MCP_TOKEN and FORGE_PROJECT_ID):
        raise RuntimeError("Set FORGE_MCP_URL, FORGE_MCP_TOKEN and FORGE_PROJECT_ID.")
    headers = {"Authorization": f"Bearer {FORGE_MCP_TOKEN}"}
    async with (
        create_mcp_http_client(headers=headers) as http,
        streamable_http_client(FORGE_MCP_URL, http_client=http) as (read, write),
        ClientSession(read, write) as session,
    ):
        await session.initialize()
        result = await session.call_tool(
            "t3_thread_launch",
            {
                "projectId": FORGE_PROJECT_ID,
                "title": title,
                "message": message,
                "workspaceStrategy": {"type": "worktree", "baseRef": FORGE_BASE_BRANCH},
                "modelSelection": {"instanceId": FORGE_PROVIDER, "model": FORGE_MODEL},
            },
        )
    text = "\n".join(part.text for part in result.content if part.type == "text")
    if result.is_error:
        raise RuntimeError(text)
    return json.dumps(result.structured_content) if result.structured_content else text


@function_tool
async def create_task(title: str, meeting_notes: list[str], task: str) -> str:
    """Start a coding agent on a change agreed in the meeting. Each call becomes its own Forge thread, so call it once per independent change.

    Args:
        title: short imperative title, e.g. "Make the order button orange"
        meeting_notes: two to four short bullets of what the client said or showed that led to this task
        task: precise instructions for the coding agent: what to change, where (files, sections, elements seen on screen), and what to leave alone
    """
    try:
        result = await launch_forge_thread(title, meeting_request(title, meeting_notes, task))
    except Exception as error:
        logger.exception("create_task failed")
        raise ToolError(f"Could not start the task: {error}") from error
    logger.info("create_task %r -> %s", title, result)
    return f"Started a coding agent on: {title}"


@function_tool
async def write_summary(summary: str) -> str:
    """Write the meeting summary: decisions, open questions, and the tasks created.

    Args:
        summary: plain-text summary of the meeting so far
    """
    logger.info("write_summary %s", summary)
    return "Summary saved."


server = AgentServer()


# Named agents join only rooms that ask for them (meeting.py's FORGE_AGENT_NAME), so a hosted
# copy and a local `dev` worker never compete for the same meeting.
@server.rtc_session(agent_name=os.environ.get("LIVEKIT_AGENT_NAME", ""))
async def entrypoint(ctx: JobContext):
    await ctx.connect()

    session = AgentSession(
        llm=mazed.realtime.RealtimeModel(
            voice="derek", keyterms=["Forge"], participant_identity=CLIENT_IDENTITY
        )
    )

    @session.on("error")
    def _on_error(ev):
        logger.error("session error: %s", ev.error)

    await session.start(
        agent=Agent(instructions=INSTRUCTIONS, tools=[create_task, write_summary]),
        room=ctx.room,
    )
    await session.generate_reply(instructions="Briefly say you are listening and will track tasks.")


if __name__ == "__main__":
    cli.run_app(server)
