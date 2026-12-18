<p align="center">
  <img src="./assets/forge/forge-mark.svg" width="80" height="80" alt="Forge logo" />
</p>

<h1 align="center">Forge</h1>

<p align="center">Talk through a change with your client. Watch coding agents build it before the call ends.</p>

Forge joins your client call as an AI participant. It listens, sees the shared screen, and turns every agreed change into a task. Each task starts a coding agent right away, several in parallel. The client follows along in their own view, with the meeting summary, each task's status, and a live preview of the site. When the developer approves a change, it is ready to ship.

Forge is a hackathon project built on [T3 Code](https://github.com/pingdotgg/t3code). It is an unofficial fork, not affiliated with or endorsed by T3 Tools, Inc.

## How it works

1. **The meeting agent** (`apps/meeting-agent`) is a Python agent built on [Mazed Percept-1](https://percept.mazed.ai) and [LiveKit](https://livekit.io). It joins the call, hears the conversation, and sees screen shares.
2. When the client asks for a change, the agent calls its `create_task` tool. That starts a Forge thread with a coding agent, in the same format as [demo/sample-request.md](./demo/sample-request.md).
3. **The developer view** is the Forge app. Each task is a normal thread with its diff, terminal, and approval controls.
4. **The client view** (`/client`) shows the meeting summary, task status (Queued, Working, Ready for review, Approved), and a live preview that reloads as agents finish.

## Run it

You need [Vite+](https://viteplus.dev/guide/) (`curl -fsSL https://vite.plus | bash`), Python 3.10+ with [uv](https://docs.astral.sh/uv/), and at least one coding agent signed in, such as [Claude Code](https://claude.com/product/claude-code).

```bash
vp i
# Use a dedicated data folder so Forge never touches an installed T3 Code.
node scripts/dev-runner.ts --home-dir ~/.forge dev
```

Open the pairing URL it prints.

### Meeting agent

```bash
cd apps/meeting-agent
cp .env.example .env.local   # Mazed key, LiveKit Cloud credentials, Forge MCP URL and token
uv run agent.py dev          # or deploy it: lk agent create (see apps/meeting-agent/README.md)
uv run meeting.py            # prints client and developer invite links
```

Each invite link opens the client view with the call built in. Join, then share your screen.

### Demo site

See [demo/README.md](./demo/README.md) for the coffee-shop site the agents edit during the demo.

## License

The source code is licensed under the [MIT License](./LICENSE). Forge is built on T3 Code by T3 Tools, Inc. The T3 Code name and branding belong to T3 Tools, Inc. See [TRADEMARK.md](./TRADEMARK.md).
