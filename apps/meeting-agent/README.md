# Forge meeting agent

A [Mazed Percept-1](https://percept.mazed.ai) agent on [LiveKit](https://livekit.io). It joins the call, hears the client, sees their shared screen, and turns each agreed change into a Forge thread through Forge's MCP endpoint (`t3_thread_launch`). Each thread runs in its own worktree.

## Settings

Copy `.env.example` to `.env.local` for local runs. The agent needs:

- `MAZED_API_KEY` and your LiveKit Cloud `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`.
- `FORGE_MCP_URL`: the Forge server's `/mcp` endpoint. Run `node apps/server/src/bin.ts mcp url --base-dir ~/.forge` on the Forge host.
- `FORGE_MCP_TOKEN`: a 30-day bot token. Run `node apps/server/src/bin.ts mcp token --label meeting-agent --base-dir ~/.forge` on the Forge host. Revoke it in Settings → Sharing & access.
- `FORGE_PROJECT_ID` (printed by `project add`) and `FORGE_BASE_BRANCH`.

## Run locally

```bash
uv run agent.py dev
uv run meeting.py      # client and developer invite links
```

Pair each browser with Forge before opening an invite link.

## LiveKit Cloud

The hosted agent is named `forge-meeting-agent`, so it only joins rooms whose invite links ask for it. Set `FORGE_AGENT_NAME=forge-meeting-agent` before running `meeting.py`. Without it, links go to an unnamed local `dev` worker.

```bash
lk agent deploy --legacy-auth                 # ship a new version
lk agent logs --legacy-auth                   # follow the logs
lk agent update-secrets --legacy-auth \
  --secrets FORGE_MCP_URL=https://<forge-host>/mcp --secrets FORGE_MCP_TOKEN=<token>
```

`--legacy-auth` uses the `LIVEKIT_*` API key from the environment (`set -a; . ./.env.local; set +a`).
