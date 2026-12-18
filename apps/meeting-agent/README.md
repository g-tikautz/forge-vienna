# Forge meeting agent

Forge uses [LiveKit](https://livekit.io) for the call and [Mazed Percept-1](https://percept.mazed.ai) for the meeting assistant. Tell the client before joining that the assistant can hear their microphone and see their shared screen.

In a shared meeting, the assistant records explicit client requests and can save a summary. A developer normally reviews each request before starting a coding agent. Demo mode skips that handoff.

## Host a shared meeting

Use the repository's Node and Vite+ versions, Python with uv, and an isolated Forge home. Run these commands from the repository root. Start the server in a terminal you can keep open and keep its pairing details private.

```bash
export FORGE_HOME="$HOME/.forge-meeting"
(cd apps/web && vp run build && vp build --mode meeting)
node apps/server/src/bin.ts serve --host 127.0.0.1 --port 3984 --base-dir "$FORGE_HOME"
```

The first build is the private workspace. The second puts a separate page in `apps/meeting-agent/dist`. The gateway requires this smaller build. Run the server, worker and gateway on the same host for this setup.

### Project and providers

In another terminal, copy [the demo site](../../demo/coffee-shop) to a **new** directory, initialize a Git repository there and commit the files. Alternatively, use an existing demo repository with a committed base branch. Register that directory as the project.

```bash
export FORGE_HOME="$HOME/.forge-meeting"
node apps/server/src/bin.ts project add ../coffee-shop-live --base-dir "$FORGE_HOME"
```

Pair the host's browser locally to configure the developer accounts in Settings. Give each developer a separate provider instance and credential profile. The developer who starts a task supplies the provider and model. A change of owner during a run leaves that run on its original provider.

For David's browser sign-in, configure the Claude Agent instance `claude-david` with its own absolute home path `$FORGE_HOME/claude-david` under the isolated server home. Leave that profile signed out. The host checks the driver, credential directory, exclusive use and identity. Remove any `CLAUDE_CODE_OAUTH_TOKEN` override from the host and that instance. Gregor's instance can use Grok Build. Use the actual instance IDs and available models from this host.

### Invites and voice

Copy `.env.example` to `.env.local` in `apps/meeting-agent`. Fill in the three LiveKit values, `MAZED_API_KEY`, the project ID printed above, and the base branch. The shared flow needs no MCP token. Set the following values for each developer. These are examples from the demo host.

```bash
cd apps/meeting-agent
export FORGE_GREGOR_PROVIDER=cursor_2 FORGE_GREGOR_MODEL=grok-4.7
export FORGE_DAVID_PROVIDER=claude-david FORGE_DAVID_MODEL=claude-sonnet-5-5
uv run --frozen meeting.py setup --base-dir "$FORGE_HOME" --agent-name forge-local
FORGE_MEETING_HOME="$FORGE_HOME" FORGE_MEETING_URL=http://127.0.0.1:3984 uv run --frozen agent.py start
```

Shell values take precedence over `.env.local`. Missing per-developer settings fall back to `FORGE_PROVIDER` and `FORGE_MODEL`. Both values must resolve before that developer can run a task. Setup writes `forge-meeting.json` with LiveKit credentials and login hashes, and `forge-invites.json` with raw codes. Keep both files private. The meeting lasts eight hours by default. Change this with `--hours`. Run setup with `--replace` to rotate the invites and start a fresh board, then restart the worker. End any existing call first.

The worker accepts only its configured room and waits for the client. While people are in the room, it checks that the assistant is too and calls it back after a lost connection. A client can leave and return while the developers stay on the call. Use `start` for a real call because development logs can include speech. Any of `FORGE_MEETING_HOME`, `FORGE_MEETING_URL`, `FORGE_AGENT_TOKEN` or `FORGE_MEETING_ROOM` selects this workflow. Incomplete settings or a rejected token never trigger a fallback to MCP.

### Expose only the meeting

Start the gateway in another terminal. It binds to loopback. Keep the server, worker, project files and pairing links private. The gateway serves the meeting build and accepts only the meeting's browser API requests. The worker always uses the private server origin.

```bash
cd apps/meeting-agent
uv run --frozen gateway.py --server-port 3984 --port 8790
```

In a separate terminal, point one temporary HTTPS tunnel at the gateway. Use an unused port for Funnel. Keep any existing private Tailscale services separate.

```bash
cloudflared tunnel --url http://127.0.0.1:8790
# Or, with Tailscale Funnel enabled
tailscale funnel --https=10000 http://127.0.0.1:8790
```

From `apps/meeting-agent`, set `FORGE_WEB_URL` to the tunnel's HTTPS origin including any port, without a path. Set `FORGE_HOME` to the same absolute directory as above. Print one invite at a time in a private terminal and give it only to that person. Anyone with an invite can take over that seat. Signing in again replaces that seat's previous session.

```bash
uv run --frozen meeting.py invite gregor --base-dir "$FORGE_HOME"
uv run --frozen meeting.py invite david --base-dir "$FORGE_HOME"
uv run --frozen meeting.py invite client --base-dir "$FORGE_HOME"
```

The host can use `--web-url http://127.0.0.1:3984` for their own invite. **Open workspace** pairs that browser with the full Forge workspace, where developers read threads and answer permission prompts.

To give a remote developer the same button, publish the server privately to your tailnet and add that origin as `workspaceUrl` in `forge-meeting.json`. Never use Funnel for it. The button issues a one-time pairing link, so it only works for someone who has both a developer invite and access to your tailnet. That access can run coding agents on the host. Pairing lasts beyond the meeting; revoke it in Settings → Sharing & access.

```bash
tailscale serve --https=8443 http://127.0.0.1:3984
```

### Run the call

1. Gregor and David open their own links, choose **Continue** and **Join meeting**. Developers start muted. David can choose **Connect Claude** on his Mac whenever he is ready. Stop sharing first, start sign-in, open Claude, then enter its one-time code back in the meeting. The credential is saved in his dedicated profile on the shared host.
2. The client sees who has joined, can choose their microphone state and can share a screen. They can speak a change or add a written request. Only the developers see the assistant log, with transcripts of what it heard and said, coding instructions, commands and file activity. They can switch to **Client view** to check what the client sees.
3. Review the instructions and owner before choosing **Start task**. Each run uses its own Git worktree on the host. A worktree separates edits but does not sandbox a provider's access to the machine.
4. Choose **View preview**, then **Share with client**. The preview renders the project's root `index.html` and `styles.css` up to 128 KiB each with scripts disabled. If the draft changes, refresh and check it again. The client signs off the exact snapshot with **Approve preview**. Publishing and merging remain separate.
5. Use **Leave** and **Sign out** to end each session. Stop the foreground tunnel with Control-C first, then the gateway, voice worker and server. A stopped tunnel does not revoke invites. Rotate them before the next meeting.

### Demo mode

Pass `--demo` during setup, or enable it for an existing room without replacing its invites:

```bash
uv run --frozen meeting.py demo on --base-dir "$FORGE_HOME"
```

- Share the **Client** invite with the judge. They can switch between **Client view**, **Developer view** and **Threads**. The last two show the meeting transcript and thread progress without giving access to the private workspace or developer controls.
- New spoken and typed requests start automatically on Gregor's configured Grok model. When the run completes and the site can be rendered, Forge approves it and updates **Current site** for everyone in the meeting. Nobody needs to open, share or approve a preview. This replaces the meeting's current snapshot, not the original repository or any external deployment. Requests still use separate worktrees based on the configured branch, so independent requests are not merged into one another.
- The **Forge AI** button in Developer view turns Mazed off for the whole room. Turning it back on reconnects it without anyone rejoining. Forge does not trigger a greeting and tells Percept to stay silent during pauses. Percept-1's plugin has no setting for idle speech, so use the off switch if you need guaranteed silence.
- Run `meeting.py demo off --base-dir "$FORGE_HOME"` to restore manual request and preview approval for the room.

## Legacy settings

Copy `.env.example` to `.env.local` for local runs. The agent needs:

- `MAZED_API_KEY` and your LiveKit Cloud `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`.
- `FORGE_MCP_URL`: the Forge server's `/mcp` endpoint. Run `node apps/server/src/bin.ts mcp url --base-dir ~/.forge` on the Forge host.
- `FORGE_MCP_TOKEN`: a 30-day bot token. Run `node apps/server/src/bin.ts mcp token --label meeting-agent --base-dir ~/.forge` on the Forge host. Revoke it in Settings → Sharing & access.
- `FORGE_PROJECT_ID` (printed by `project add`) and `FORGE_BASE_BRANCH`.

## Run legacy mode locally

```bash
uv run agent.py dev
uv run meeting.py links   # client and developer links with an 8-hour LiveKit token
```

Pair each browser with Forge before opening an invite link.

## Legacy LiveKit Cloud deployment

The hosted agent is named `forge-meeting-agent`, so it only joins rooms whose invite links ask for it. Set `FORGE_AGENT_NAME=forge-meeting-agent` before running `meeting.py`. Without it, links go to an unnamed local `dev` worker.

```bash
lk agent deploy --legacy-auth                 # ship a new version
lk agent logs --legacy-auth                   # follow the logs
lk agent update-secrets --legacy-auth \
  --secrets FORGE_MCP_URL=https://<forge-host>/mcp --secrets FORGE_MCP_TOKEN=<token>
```

`--legacy-auth` uses the `LIVEKIT_*` API key from the environment (`set -a; . ./.env.local; set +a`).

## Tests

The tests use synthetic values and a loopback server. They do not read `.env.local`.

```bash
uv run --frozen python -m unittest discover tests
```
