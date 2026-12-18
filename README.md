<p align="center">
  <img src="./assets/forge/forge-mark.svg" width="80" height="80" alt="Forge logo" />
</p>

<h1 align="center">Forge</h1>

<p align="center">Talk through a change with your client. Watch coding agents build it before the call ends.</p>

Forge is a hackathon project built on [T3 Code](https://github.com/pingdotgg/t3code). It is an unofficial fork, not affiliated with or endorsed by T3 Tools, Inc.

## The problem

Clients explain changes on calls, but the context often gets lost between the screen share, the ticket and the person doing the work. The client has to wait for another round of screenshots or another meeting to find out whether the team understood the request.

## How it works

1. **Talk through the change.** In the shared call, [Mazed Percept-1](https://percept.mazed.ai) listens to the client and can see their shared screen over [LiveKit](https://livekit.io). It turns explicit requests into structured tasks. A developer can turn the assistant off at any time, and the client can also type a request.
2. **Follow the work.** Developers see the assistant log and how each request becomes a coding thread. Agents work in separate Git worktrees. The client sees the site and request status without needing workspace access.
3. **See the result in the call.** Normally a developer shares an exact preview and the client signs it off. In demo mode, new requests go straight to Gregor's configured Grok model and successful changes appear automatically on the meeting's demo page. Judges can switch to read-only Developer view and Threads while staying signed in as Client. The demo updates the meeting page only; it does not merge or deploy the source site.

## Run it

You need [Vite+](https://viteplus.dev/guide/) (`curl -fsSL https://vite.plus | bash`), Python 3.10+ with [uv](https://docs.astral.sh/uv/), and at least one coding agent signed in, such as [Claude Code](https://claude.com/product/claude-code).

```bash
vp i
# Use a dedicated data folder so Forge never touches an installed T3 Code.
node scripts/dev-runner.ts --home-dir ~/.forge dev
```

Open the pairing URL it prints.

To start the shared call, follow [Host a shared meeting](./apps/meeting-agent/README.md#host-a-shared-meeting) for LiveKit, Mazed, the separate developer and client invites, and demo mode. [The coffee-shop demo](./demo/README.md) provides a sample site and request.

## License

The source code is licensed under the [MIT License](./LICENSE). Forge is built on T3 Code by T3 Tools, Inc. The T3 Code name and branding belong to T3 Tools, Inc. See [TRADEMARK.md](./TRADEMARK.md).
