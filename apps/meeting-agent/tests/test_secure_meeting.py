"""Run from apps/meeting-agent: uv run python -m unittest discover tests"""

import asyncio
import contextlib
import hashlib
import io
import json
import os
import stat
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from aiohttp import web
from aiohttp.test_utils import TestServer

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# Importing agent.py loads .env.local and reads the environment; tests must see neither.
with patch("dotenv.load_dotenv"), patch.dict(os.environ, {}, clear=True):
    import agent
    import meeting

ENV = {
    "LIVEKIT_URL": "wss://livekit.test",
    "LIVEKIT_API_KEY": "synthetic-key",
    "LIVEKIT_API_SECRET": "synthetic-secret",
    "FORGE_PROJECT_ID": "project-test",
    "FORGE_WEB_URL": "https://forge.test",
}


class TemporaryHome(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.home = self.root / "forge"

    def run_cli(self, *argv, env=None):
        output = io.StringIO()
        values = {"HOME": str(self.root), **ENV, **(env or {})}
        with (
            patch.object(meeting, "load_dotenv"),
            patch.dict(os.environ, values, clear=True),
            contextlib.redirect_stdout(output),
        ):
            meeting.main(list(argv))
        return output.getvalue()

    def setup_meeting(self, *argv, env=None):
        return self.run_cli("setup", "--base-dir", str(self.home), *argv, env=env)

    def read(self, name):
        return json.loads((self.home / name).read_text())


class SetupTest(TemporaryHome):
    def test_writes_the_server_contract_and_prints_no_secrets(self):
        output = self.setup_meeting(
            env={
                "FORGE_PROVIDER": "claudeAgent",
                "FORGE_MODEL": "shared-model",
                "FORGE_DAVID_PROVIDER": "codex",
                "FORGE_DAVID_MODEL": "david-model",
            }
        )
        config, invites = self.read("forge-meeting.json"), self.read("forge-invites.json")

        def hashed(name):
            return hashlib.sha256(invites[name].encode()).hexdigest()

        self.assertEqual(set(invites), {"gregor", "david", "client", "agent", "room"})
        self.assertEqual(len({invites[name] for name in meeting.INVITEES}), 4)
        expires_at = config.pop("expiresAt")
        self.assertIsInstance(expires_at, int)
        self.assertAlmostEqual(expires_at / 1000, time.time() + 8 * 3600, delta=60)
        self.assertEqual(
            config,
            {
                "room": invites["room"],
                "title": "Forge meeting",
                "projectId": "project-test",
                "baseBranch": "main",
                "livekit": {
                    "url": "wss://livekit.test",
                    "apiKey": "synthetic-key",
                    "apiSecret": "synthetic-secret",
                },
                "members": [
                    {
                        "identity": "gregor",
                        "name": "Gregor",
                        "role": "developer",
                        "codeHash": hashed("gregor"),
                        "providerId": "claudeAgent",
                        "model": "shared-model",
                    },
                    {
                        "identity": "david",
                        "name": "David",
                        "role": "developer",
                        "codeHash": hashed("david"),
                        "providerId": "codex",
                        "model": "david-model",
                    },
                    {
                        "identity": "client",
                        "name": "Client",
                        "role": "client",
                        "codeHash": hashed("client"),
                    },
                ],
                "agentHash": hashed("agent"),
            },
        )
        for name in ("forge-meeting.json", "forge-invites.json"):
            self.assertEqual(stat.S_IMODE((self.home / name).stat().st_mode), 0o600)
        self.assertEqual(len(list(self.home.iterdir())), 2)
        for secret in (*(invites[name] for name in meeting.INVITEES), "synthetic-"):
            self.assertNotIn(secret, output)

    def test_replace_is_explicit(self):
        self.setup_meeting("--room", "first")
        (self.home / "forge-meeting.json").chmod(0o644)
        with self.assertRaisesRegex(SystemExit, "--replace"):
            self.setup_meeting("--room", "second")
        self.assertEqual(self.read("forge-meeting.json")["room"], "first")
        self.setup_meeting("--room", "second", "--replace")
        self.assertEqual(self.read("forge-invites.json")["room"], "second")
        self.assertEqual(stat.S_IMODE((self.home / "forge-meeting.json").stat().st_mode), 0o600)

    def test_demo_can_be_enabled_without_rotating_invites(self):
        self.setup_meeting(env={"FORGE_GREGOR_PROVIDER": "cursor", "FORGE_GREGOR_MODEL": "grok-test"})
        invites = self.read("forge-invites.json")
        base = ("--base-dir", str(self.home))
        self.run_cli("demo", "on", *base)
        self.assertIs(self.read("forge-meeting.json")["demoMode"], True)
        self.assertEqual(self.read("forge-invites.json"), invites)
        self.run_cli("demo", "off", *base)
        self.assertNotIn("demoMode", self.read("forge-meeting.json"))

    def test_refuses_unsafe_homes_and_missing_settings(self):
        live = self.root / ".t3" / "userdata"
        live.mkdir(parents=True)
        (self.root / "alias").symlink_to(live)
        for home in (live, live.parent, self.root / "alias"):
            with self.assertRaisesRegex(SystemExit, "live install"):
                self.run_cli("setup", "--base-dir", str(home))
        self.assertEqual(list(live.iterdir()), [])
        with self.assertRaisesRegex(SystemExit, "absolute"):
            self.run_cli("setup", "--base-dir", "relative")
        for name in ("FORGE_PROJECT_ID", "LIVEKIT_API_SECRET"):
            with self.assertRaisesRegex(SystemExit, name):
                self.setup_meeting(env={name: ""})
        with self.assertRaisesRegex(SystemExit, "FORGE_DAVID_MODEL"):
            self.setup_meeting(
                env={
                    "FORGE_PROVIDER": "claudeAgent",
                    "FORGE_MODEL": "shared-model",
                    "FORGE_DAVID_PROVIDER": "codex",
                }
            )
        self.assertFalse(self.home.exists())

    def test_prints_exactly_one_invite(self):
        self.setup_meeting()
        invites = self.read("forge-invites.json")
        base = ("--base-dir", str(self.home))
        self.assertEqual(
            self.run_cli("invite", "client", *base),
            f"https://forge.test/meet#{invites['client']}\n",
        )
        self.assertEqual(self.run_cli("invite", "agent", "--code", *base), f"{invites['agent']}\n")
        with self.assertRaisesRegex(SystemExit, "--code"):
            self.run_cli("invite", "agent", *base)
        with self.assertRaisesRegex(SystemExit, "https"):
            self.run_cli("invite", "client", *base, "--web-url", "http://forge.test")


class AgentSettingsTest(TemporaryHome):
    def test_home_supplies_room_token_and_agent_name(self):
        self.setup_meeting("--agent-name", "local-agent")
        invites = self.read("forge-invites.json")
        env = {
            "FORGE_MEETING_HOME": str(self.home),
            "FORGE_MEETING_URL": "http://127.0.0.1:3773/",
        }
        loaded = agent.load_meeting(env)
        self.assertEqual(
            loaded,
            agent.Meeting(
                "http://127.0.0.1:3773", invites["room"], "local-agent", invites["agent"]
            ),
        )
        self.assertNotIn(invites["agent"], repr(loaded))
        for extra in ({"LIVEKIT_AGENT_NAME": "other"}, {"FORGE_AGENT_TOKEN": "stale"}):
            with self.assertRaises(meeting.MeetingError):
                agent.load_meeting({**env, **extra})

    def test_partial_settings_never_select_legacy_mode(self):
        explicit = {
            "FORGE_MEETING_URL": "https://forge.test",
            "FORGE_AGENT_TOKEN": "synthetic-token",
            "FORGE_MEETING_ROOM": "room",
        }
        self.assertIsNone(agent.load_meeting({"FORGE_MCP_TOKEN": "legacy"}))
        self.assertEqual(agent.load_meeting(explicit).room, "room")
        for name in explicit:
            with self.assertRaises(meeting.MeetingError):
                agent.load_meeting({**explicit, name: "", "FORGE_MCP_TOKEN": "legacy"})
        for url in ("http://forge.test", "https://user:pass@forge.test", "https://forge.test/x"):
            with self.assertRaises(meeting.MeetingError):
                agent.load_meeting({**explicit, "FORGE_MEETING_URL": url})


class AgentMeetingTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.requests, self.status = [], 204
        app = web.Application()
        app.router.add_route("*", "/{path:.*}", self.handle)
        self.server = TestServer(app)
        await self.server.start_server()
        self.addAsyncCleanup(self.server.close)
        self.meeting = agent.Meeting(
            str(self.server.make_url("/")).rstrip("/"), "room", "local-agent", "synthetic-token"
        )
        self.request_task, self.write_summary = agent.meeting_tools(self.meeting)

    async def handle(self, request):
        self.requests.append(
            (
                request.method,
                request.path,
                request.headers.get("Authorization"),
                await request.json(),
            )
        )
        headers = {"Location": "/elsewhere"} if self.status == 307 else {}
        return web.Response(status=self.status, text="untrusted body", headers=headers)

    async def test_submits_the_request_and_summary_contracts(self):
        result = await self.request_task(" Orange CTA ", ["Stand out", " "], "Change #cta.")
        self.assertIn("Request recorded", result)
        self.assertEqual(await self.write_summary("Done."), "Summary saved in Forge.")
        endpoint = ("POST", "/api/forge/agent", "Bearer synthetic-token")
        self.assertEqual(
            self.requests,
            [
                (
                    *endpoint,
                    {
                        "room": "room",
                        "type": "request",
                        "title": "Orange CTA",
                        "notes": ["Stand out"],
                        "task": "Change #cta.",
                    },
                ),
                (*endpoint, {"room": "room", "type": "summary", "summary": "Done."}),
            ],
        )

    async def test_oversized_input_is_not_sent(self):
        for title, notes, task in (
            ("x" * 161, [], "task"),
            ("title", ["x" * 501], "task"),
            ("title", ["note"] * 9, "task"),
            ("title", [], "\U0001f600" * 2001),
            ("title", [], " "),
        ):
            with self.assertRaises(agent.ToolError):
                await self.request_task(title, notes, task)
        self.assertEqual(self.requests, [])

    async def test_failures_are_reported_without_fallback_redirect_or_leak(self):
        with patch.object(agent, "launch_forge_thread", AsyncMock()) as launch:
            for self.status in (307, 401, 500):
                with (
                    self.assertLogs(agent.logger, "ERROR") as logs,
                    self.assertRaisesRegex(agent.ToolError, "did not save") as failure,
                ):
                    await self.write_summary("private summary")
                for text in (str(failure.exception), *logs.output):
                    for secret in ("synthetic-token", "untrusted body", "private summary"):
                        self.assertNotIn(secret, text)
            self.assertEqual(len(self.requests), 3)
            await self.server.close()
            with (
                self.assertLogs(agent.logger, "ERROR"),
                self.assertRaisesRegex(agent.ToolError, "unknown whether"),
            ):
                await self.write_summary("private summary")
            launch.assert_not_called()

    async def test_only_the_configured_room_is_accepted(self):
        for room, accepted in (("room", True), ("other", False)):
            request = MagicMock(room=SimpleNamespace(name=room))
            request.accept, request.reject = AsyncMock(), AsyncMock()
            with patch.object(agent, "MEETING", self.meeting):
                await agent.accept_configured_room(request)
            self.assertEqual(request.accept.await_count, int(accepted))
            self.assertEqual(request.reject.await_count, int(not accepted))

    async def test_client_voice_tracks_enable_disable_and_rejoins_without_greeting(self):
        ctx = MagicMock()
        ctx.job.room.name = "room"
        ctx.connect = AsyncMock()
        ctx.room.remote_participants = {}
        def voice_session():
            return MagicMock(
                start=AsyncMock(),
                generate_reply=AsyncMock(),
                aclose=AsyncMock(),
                wait_closed=asyncio.Event().wait,
            )

        first, second, third = (voice_session() for _ in range(3))
        checks = asyncio.Queue()

        async def wait_for_check():
            release = asyncio.Event()
            checks.put_nowait(release)
            await release.wait()

        async def next_check():
            return await asyncio.wait_for(checks.get(), timeout=1)

        with (
            patch.object(agent, "MEETING", self.meeting),
            patch.object(agent, "assistant_enabled", AsyncMock(return_value=True)) as enabled,
            patch.object(agent, "wait_for_voice_check", wait_for_check),
            patch.object(agent.mazed, "PerceptSession", side_effect=[first, second, third]) as model,
        ):
            ctx.room.remote_participants["gregor"] = SimpleNamespace(sid="one")
            await agent.entrypoint(ctx)
            try:
                release = await next_check()
                enabled.assert_not_awaited()
                model.assert_not_called()
                ctx.room.remote_participants["client"] = SimpleNamespace(sid="two")
                release.set()
                release = await next_check()
                first.start.assert_awaited_once_with(ctx.room)
                enabled.return_value = False
                release.set()
                release = await next_check()
                first.aclose.assert_awaited_once()
                self.assertEqual(model.call_count, 1)
                enabled.return_value = True
                release.set()
                release = await next_check()
                second.start.assert_awaited_once_with(ctx.room)
                ctx.room.remote_participants["client"] = SimpleNamespace(sid="three")
                release.set()
                await next_check()
                second.aclose.assert_awaited_once()
                third.start.assert_awaited_once_with(ctx.room)
            finally:
                await ctx.add_shutdown_callback.call_args.args[0]()
            ctx.job.room.name = "other"
            ctx.connect.reset_mock()
            with self.assertRaises(RuntimeError):
                await agent.entrypoint(ctx)
            ctx.connect.assert_not_awaited()
        for call in model.call_args_list:
            self.assertEqual(call.kwargs["participant_identity"], "client")
            self.assertFalse(call.kwargs["greet"])
            self.assertEqual(
                [tool.info.name for tool in call.kwargs["tools"]], ["request_task", "write_summary"]
            )
        for session in (first, second, third):
            session.generate_reply.assert_not_awaited()

    async def test_calls_the_agent_back_into_a_room_that_lost_it(self):
        def room(*kinds):
            people = [SimpleNamespace(kind=kind) for kind in kinds]
            return SimpleNamespace(participants=people)

        lk = MagicMock()
        lk.room.list_participants = AsyncMock(return_value=room(0, 0))
        lk.agent_dispatch.create_dispatch = AsyncMock()
        self.assertTrue(await agent.ensure_dispatched(self.meeting, lk, False))
        lk.agent_dispatch.create_dispatch.assert_not_awaited()
        with self.assertLogs(agent.logger, "WARNING"):
            self.assertFalse(await agent.ensure_dispatched(self.meeting, lk, True))
        request = lk.agent_dispatch.create_dispatch.await_args.args[0]
        self.assertEqual((request.agent_name, request.room), ("local-agent", "room"))
        for present in (room(), room(0, agent.AGENT_KIND)):
            lk.room.list_participants.return_value = present
            self.assertFalse(await agent.ensure_dispatched(self.meeting, lk, True))
        lk.agent_dispatch.create_dispatch.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
