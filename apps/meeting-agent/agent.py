import asyncio
import contextlib
import json
import logging
import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path

import aiohttp
from dotenv import load_dotenv
from livekit import api, rtc
from livekit.agents import (
    Agent,
    AgentServer,
    AgentSession,
    AutoSubscribe,
    JobContext,
    JobRequest,
    ToolError,
    cli,
    function_tool,
)
from livekit.agents.voice.room_io import RoomOptions
from livekit.plugins import mazed
from livekit.plugins.mazed import _protocol as percept
from livekit.plugins.mazed._connection import PerceptError
from mcp import ClientSession
from mcp.client.streamable_http import create_mcp_http_client, streamable_http_client

from meeting import CONFIG_FILE, INVITES_FILE, MeetingError, private_home, read_private, web_origin

load_dotenv(Path(__file__).resolve().parent / ".env.local")

logger = logging.getLogger("forge-meeting-agent")
AGENT_KIND = api.ParticipantInfo.Kind.AGENT

# Legacy mode: Forge's MCP endpoint (`t3 mcp url`) and a bot token from `t3 mcp token --label meeting-agent`.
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

MEETING_INSTRUCTIONS = (
    "You are Forge, a meeting assistant on a live call with a client and developers. "
    "Listen to the discussion and look at the shared screen when it is relevant. "
    "When the client explicitly asks for a concrete change or asks you to track an action item, call request_task "
    "with a clear, self-contained task a coding agent could act on without hearing the call. "
    "Say that the request was recorded; don't claim it was implemented or approved. "
    "Call write_summary only when asked to summarize. "
    "Stay silent on join, reconnect, pauses and silence. Never check if anyone is still there, "
    "prompt them to speak, or narrate that you are listening. Speak only to answer the client "
    "or confirm a task you recorded. Keep spoken replies to one or two short sentences."
)

MEETING_SETTINGS = (
    "FORGE_MEETING_HOME",
    "FORGE_MEETING_URL",
    "FORGE_AGENT_TOKEN",
    "FORGE_MEETING_ROOM",
)


@dataclass(frozen=True)
class Meeting:
    """The one meeting this agent may join, and the Forge origin it reports to."""

    origin: str
    room: str
    agent_name: str
    token: str = field(repr=False)


def load_meeting(env: Mapping[str, str]) -> Meeting | None:
    """None means legacy mode. A partly configured meeting fails instead of falling back to it."""
    values = {name: env.get(name, "").strip() for name in MEETING_SETTINGS}
    if not any(values.values()):
        return None
    if not values["FORGE_MEETING_URL"]:
        raise MeetingError("Set FORGE_MEETING_URL to the Forge web origin.")
    origin = web_origin("FORGE_MEETING_URL", values["FORGE_MEETING_URL"])
    token, room = values["FORGE_AGENT_TOKEN"], values["FORGE_MEETING_ROOM"]
    agent_name = env.get("LIVEKIT_AGENT_NAME", "").strip()

    if values["FORGE_MEETING_HOME"]:
        if token or room:
            raise MeetingError(
                "FORGE_MEETING_HOME already provides the token and room. "
                "Unset FORGE_AGENT_TOKEN and FORGE_MEETING_ROOM."
            )
        home = private_home(values["FORGE_MEETING_HOME"])
        invites, config = read_private(home, INVITES_FILE), read_private(home, CONFIG_FILE)
        token, room = invites.get("agent"), invites.get("room")
        if config.get("room") != room:
            raise MeetingError(f"{INVITES_FILE} and {CONFIG_FILE} name different rooms.")
        configured_name = (config.get("livekit") or {}).get("agentName", "")
        if agent_name and agent_name != configured_name:
            raise MeetingError(f"LIVEKIT_AGENT_NAME does not match agentName in {CONFIG_FILE}.")
        agent_name = configured_name

    if not (isinstance(token, str) and token and isinstance(room, str) and room):
        raise MeetingError(
            "Set FORGE_MEETING_HOME, or both FORGE_AGENT_TOKEN and FORGE_MEETING_ROOM."
        )
    if not (token.isascii() and token.isprintable() and " " not in token):
        raise MeetingError("The agent token has characters that cannot be sent in a header.")
    return Meeting(origin=origin, room=room, agent_name=agent_name, token=token)


async def submit(meeting: Meeting, payload: dict[str, object]) -> bool | None:
    """Raises ToolError unless Forge accepted the message."""
    kind = payload["type"]
    enabled = None
    try:
        async with (
            aiohttp.ClientSession(
                timeout=aiohttp.ClientTimeout(total=3 if kind == "settings" else 15)
            ) as http,
            http.post(
                f"{meeting.origin}/api/forge/agent",
                json={"room": meeting.room, **payload},
                headers={"Authorization": f"Bearer {meeting.token}"},
                # Following a redirect could carry the token to another origin.
                allow_redirects=False,
            ) as response,
        ):
            status = response.status
            if status == 200 and kind == "settings":
                settings = await response.json()
                if isinstance(settings, dict) and isinstance(settings.get("enabled"), bool):
                    enabled = settings["enabled"]
    except (aiohttp.ClientError, TimeoutError, OSError, ValueError) as error:
        logger.error("%s submission failed: %s", kind, type(error).__name__)
        raise ToolError(
            f"Forge did not answer, so it is unknown whether the {kind} was saved. "
            "Tell the developers to check before you send it again."
        ) from None
    if not 200 <= status < 300:
        logger.error("%s submission refused: HTTP %d", kind, status)
        raise ToolError(f"Forge did not save the {kind} (HTTP {status}). Tell the developers.")
    if kind != "settings":
        logger.info("%s submitted", kind)
    return enabled


async def assistant_enabled(meeting: Meeting) -> bool:
    with contextlib.suppress(ToolError):
        return await submit(meeting, {"type": "settings"}) is True
    return False


async def wait_for_voice_check() -> None:
    await asyncio.sleep(2)


def bounded(name: str, value: str, limit: int) -> str:
    """Forge's limits (packages/contracts forgeMeeting.ts) count UTF-16 units, as JavaScript does."""
    value = value.strip()
    if not value:
        raise ToolError(f"{name} is required.")
    if len(value.encode("utf-16-le", "surrogatepass")) // 2 > limit:
        raise ToolError(f"Not sent: {name} is longer than {limit} characters. Shorten it.")
    return value


def meeting_tools(meeting: Meeting) -> list:
    @function_tool
    async def request_task(title: str, meeting_notes: list[str], task: str) -> str:
        """Record a change explicitly requested by the client. Call it once per independent change.

        Args:
            title: short imperative title, e.g. "Make the order button orange"
            meeting_notes: two to four short bullets of what the client said or showed that led to this task
            task: precise instructions for the coding agent: what to change, where (files, sections, elements seen on screen), and what to leave alone
        """
        title, task = bounded("title", title, 160), bounded("task", task, 4000)
        notes = [bounded("each note", note, 500) for note in meeting_notes if note.strip()]
        if len(notes) > 8:
            raise ToolError("Not sent: use at most 8 notes.")
        await submit(meeting, {"type": "request", "title": title, "notes": notes, "task": task})
        return f"Request recorded on the Forge task board: {title}."

    @function_tool
    async def write_summary(summary: str) -> str:
        """Save the meeting summary in Forge: decisions, open questions, and the tasks requested.

        Args:
            summary: plain-text summary of the meeting so far
        """
        summary = bounded("summary", summary, 4000)
        await submit(meeting, {"type": "summary", "summary": summary})
        return "Summary saved in Forge."

    return [request_task, write_summary]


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
    logger.info("write_summary %r", summary)
    return "Summary written to the agent log only. It is not saved in Forge."


try:
    MEETING = load_meeting(os.environ)
except MeetingError as error:
    raise SystemExit(f"error: {error}") from None

server = AgentServer(host="127.0.0.1", port=0, num_idle_processes=1) if MEETING else AgentServer()


async def accept_configured_room(request: JobRequest) -> None:
    if MEETING and request.room.name != MEETING.room:
        logger.warning("rejected a job for a room other than the configured meeting")
        # Another worker with this agent name may be serving that room.
        await request.reject(terminate=False)
        return
    await request.accept()


async def ensure_dispatched(meeting: Meeting, lk: api.LiveKitAPI, waiting: bool) -> bool:
    """Calls this agent into a room that has people but no agent, and returns whether it is waiting.

    LiveKit dispatches once, when a room opens. A worker that is offline at that moment is never
    asked again. Two checks in a row leave time for the normal dispatch to arrive."""
    try:
        listed = await lk.room.list_participants(api.ListParticipantsRequest(room=meeting.room))
    except api.TwirpError as error:
        if error.code == "not_found":
            return False
        raise
    people = [person for person in listed.participants if person.kind != AGENT_KIND]
    if not people or len(people) < len(listed.participants):
        return False
    if not waiting:
        return True
    await lk.agent_dispatch.create_dispatch(
        api.CreateAgentDispatchRequest(agent_name=meeting.agent_name, room=meeting.room)
    )
    logger.warning("the meeting had no assistant, so it was called in again")
    return False


async def watch_room(meeting: Meeting) -> None:
    waiting = False
    async with api.LiveKitAPI() as lk:
        while True:
            try:
                waiting = (
                    await ensure_dispatched(meeting, lk, waiting)
                    if await assistant_enabled(meeting)
                    else False
                )
            except Exception as error:  # noqa: BLE001 -- a network drop must not end the watch
                logger.warning("could not check the meeting room: %s", type(error).__name__)
                waiting = False
            await asyncio.sleep(5)


if MEETING and MEETING.agent_name:
    watcher: asyncio.Task | None = None

    @server.on("worker_registered")
    def _watch(*_: object) -> None:
        global watcher
        if watcher is None:
            watcher = asyncio.create_task(watch_room(MEETING))


async def serve_meeting(ctx: JobContext, meeting: Meeting) -> None:
    # Keep the LiveKit job in the room so turning Mazed back on doesn't require anyone to rejoin.
    session: mazed.PerceptSession | None = None
    entries: asyncio.Queue[tuple[str, str]] = asyncio.Queue(maxsize=200)

    def record(kind: str, text: str = "") -> None:
        with contextlib.suppress(asyncio.QueueFull):
            entries.put_nowait((kind, text.strip()[:500]))

    async def send_entries() -> None:
        while True:
            kind, text = await entries.get()
            with contextlib.suppress(ToolError):
                await submit(meeting, {"type": "log", "kind": kind, "text": text})

    def on_transcript(segments, participant=None, _publication=None) -> None:
        identity = participant.identity if participant else ""
        kind = (
            "heard"
            if identity == "client"
            else "said"
            if identity.startswith("percept-1")
            else None
        )
        for segment in segments:
            if kind and segment.final and segment.text.strip():
                record(kind, segment.text)

    async def close() -> None:
        nonlocal session
        if session is None:
            return
        await session.aclose()
        # Mazed 0.1.0 leaves its room handlers registered after close. LiveKit refuses
        # duplicate topics when the client comes back.
        room = ctx.room
        if session._conn is not None:
            room.off("participant_disconnected", session._conn._on_participant_left)
        room.unregister_text_stream_handler(percept.EVENT_TOPIC)
        room.unregister_text_stream_handler(percept.TEXT_TOPIC)
        room.unregister_byte_stream_handler(percept.AUDIO_TOPIC)
        if room.isconnected():
            room.local_participant.unregister_rpc_method(percept.RPC_TOOL)
            room.local_participant.unregister_rpc_method(percept.RPC_CLEAR)
        session = None

    async def open_session() -> bool:
        nonlocal session
        session = mazed.PerceptSession(
            instructions=MEETING_INSTRUCTIONS,
            tools=meeting_tools(meeting),
            participant_identity="client",
            keyterms=["Forge"],
            voice="derek",
            greet=False,
        )
        try:
            await session.start(ctx.room)
        except Exception as error:  # noqa: BLE001 -- retry on transient Percept start failures
            logger.error("Percept-1 did not start: %s", type(error).__name__)
            record("error", str(error) if isinstance(error, PerceptError) else "")
            await close()
            return False
        record("joined")
        return True

    async def watch_client() -> None:
        active_sid = None
        closed = None
        delay = 2
        retry_at = 0.0
        loop = asyncio.get_running_loop()
        try:
            while True:
                enabled = "client" in ctx.room.remote_participants and await assistant_enabled(meeting)
                client = ctx.room.remote_participants.get("client") if enabled else None
                sid = client.sid if client is not None else None
                if sid != active_sid:
                    delay, retry_at = 2, 0.0
                if closed and (sid != active_sid or closed.done()):
                    closed.cancel()
                    await asyncio.gather(closed, return_exceptions=True)
                    closed = None
                    await close()
                    record("left")
                active_sid = sid
                if sid and closed is None and loop.time() >= retry_at:
                    if await open_session() and session is not None:
                        delay = 2
                        closed = asyncio.create_task(session.wait_closed())
                    else:
                        retry_at = loop.time() + delay
                        delay = min(delay * 2, 30)
                await wait_for_voice_check()
        finally:
            if closed:
                closed.cancel()
                await asyncio.gather(closed, return_exceptions=True)
            await close()

    sender = asyncio.create_task(send_entries())
    voice = asyncio.create_task(watch_client())

    async def shutdown() -> None:
        for task in (voice, sender):
            task.cancel()
        await asyncio.gather(voice, sender, return_exceptions=True)

    ctx.room.on("transcription_received", on_transcript)
    ctx.add_shutdown_callback(shutdown)
    await ctx.connect(auto_subscribe=AutoSubscribe.SUBSCRIBE_NONE)


# Named agents join only rooms that ask for them, so a hosted copy and a local `dev` worker
# never compete for the same meeting.
@server.rtc_session(
    agent_name=MEETING.agent_name if MEETING else os.environ.get("LIVEKIT_AGENT_NAME", ""),
    on_request=accept_configured_room,
)
async def entrypoint(ctx: JobContext):
    if MEETING and ctx.job.room.name != MEETING.room:
        raise RuntimeError("This job is not for the configured meeting room.")
    if MEETING:
        await serve_meeting(ctx, MEETING)
        return
    await ctx.connect()

    agent = Agent(instructions=INSTRUCTIONS, tools=[create_task, write_summary])
    session = AgentSession(
        llm=mazed.realtime.RealtimeModel(
            voice="derek", keyterms=["Forge"], participant_identity=CLIENT_IDENTITY
        )
    )

    @session.on("error")
    def _on_error(ev):
        logger.error("session error: %s", ev.error)

    await session.start(agent=agent, room=ctx.room, room_options=RoomOptions())
    await session.generate_reply(instructions="Briefly say you are listening and will track tasks.")


if __name__ == "__main__":
    cli.run_app(server)
