import asyncio
import gzip
import tempfile
import unittest
from pathlib import Path

from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer, unused_port
from yarl import URL

import gateway

AUTH = {"Authorization": "Bearer synthetic-token"}


class GatewayTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.dist = self.root / "dist"
        files = {
            "index.html": "private workspace",
            "meet.html": '<script type="module" src="/assets/app-B1_x.js"></script>',
            "epub-preview.html": "epub",
            "manifest.webmanifest": "{}",
            "favicon.ico": "icon",
            ".vite/manifest.json": "{}",
            "assets/app-B1_x.js": "export {}",
            "assets/app-B1_x.js.map": "{}",
            "assets/app.JS.MAP": "{}",
            "assets/page.html": "<script>1</script>",
            "assets/site.css": "body {}",
            "assets/icon.svg": "<svg/>",
            "assets/inter.woff2": "font",
            "assets/config.json": "secret",
            "assets/.hidden.js": "secret",
            "assets/.dir/x.js": "secret",
        }
        for name, text in files.items():
            file = self.dist / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(text)
        (self.root / "secret.js").write_text("secret")
        (self.root / "out").mkdir()
        (self.root / "out/x.js").write_text("secret")
        (self.dist / "assets/link.js").symlink_to(self.root / "secret.js")
        (self.dist / "assets/linkdir").symlink_to(self.root / "out")

        self.seen = []
        self.reply = lambda: web.json_response(
            {"ok": True}, headers={"Set-Cookie": "a=b", "X-Up": "1"}
        )

        async def upstream(request):
            self.seen.append(
                (request.method, request.raw_path, dict(request.headers), await request.read())
            )
            return self.reply()

        app = web.Application()
        app.router.add_route("*", "/{path:.*}", upstream)
        self.upstream = TestServer(app)
        await self.upstream.start_server()
        self.addAsyncCleanup(self.upstream.close)
        self.gateway = await self.start(self.upstream.port)
        self.client = ClientSession()
        self.addAsyncCleanup(self.client.close)

    async def start(self, port):
        server = TestServer(gateway.create_app(self.dist, port))
        await server.start_server()
        self.addAsyncCleanup(server.close)
        return server

    async def call(self, method, path, server=None, **kwargs):
        url = URL(f"http://127.0.0.1:{(server or self.gateway).port}{path}", encoded=True)
        async with self.client.request(method, url, allow_redirects=False, **kwargs) as response:
            return response.status, response.headers, await response.read()

    async def raw(self, method, target):
        """Sends the target byte for byte; HTTP clients normalize dots and empty queries away."""
        reader, writer = await asyncio.open_connection("127.0.0.1", self.gateway.port)
        writer.write(
            f"{method} {target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n"
            "Authorization: Bearer synthetic-token\r\nContent-Type: application/json\r\n"
            "Content-Length: 2\r\n\r\n{}".encode()
        )
        reply = await reader.read()
        writer.close()
        await writer.wait_closed()
        return int(reply.split(b" ", 2)[1]), reply

    async def post(self, path="/api/forge/state", data=b"{}", headers=None, **kwargs):
        merged = {**AUTH, "Content-Type": "application/json", **(headers or {})}
        return await self.call("POST", path, data=data, headers=merged, **kwargs)

    async def test_page_redirect_and_policy(self):
        status, headers, _ = await self.call("GET", "/?invite=x")
        self.assertEqual((status, headers["Location"]), (302, "/meet"))
        for path in ("/meet", "/meet/", "/meet?room=x"):
            status, headers, body = await self.call("GET", path)
            self.assertEqual((status, body), (200, (self.dist / "meet.html").read_bytes()))
        scripts = next(
            part
            for part in headers["Content-Security-Policy"].split("; ")
            if part.startswith("script-src")
        )
        self.assertEqual(scripts, "script-src 'self'")
        self.assertEqual(headers["Referrer-Policy"], "no-referrer")
        self.assertEqual(headers["Cache-Control"], "no-store")
        status, _, body = await self.call("HEAD", "/meet")
        self.assertEqual((status, body), (200, b""))

    async def test_static_allowlist(self):
        for path, kind in {
            "/assets/app-B1_x.js": "text/javascript; charset=utf-8",
            "/assets/site.css": "text/css; charset=utf-8",
            "/assets/icon.svg": "image/svg+xml",
            "/assets/inter.woff2": "font/woff2",
        }.items():
            status, headers, _ = await self.call("GET", path)
            self.assertEqual((status, headers["Content-Type"]), (200, kind), path)
            self.assertEqual(headers["X-Content-Type-Options"], "nosniff")

    async def test_everything_else_is_refused(self):
        for path in (
            "/meet.html", "/manifest.webmanifest", "/favicon.ico", "/assets/config.json", "/assets/page.html",
            "/index.html", "/epub-preview.html", "/.vite/manifest.json", "/.well-known/t3",
            "/assets", "/assets/", "/assets/pdfjs-1.2.3", "/assets/pdfjs-1.2.3/",
            "/assets/app-B1_x.js.map", "/assets/app.JS.MAP", "/assets/missing.js",
            "/assets/.hidden.js", "/assets/.dir/x.js", "/assets/link.js", "/assets/linkdir/x.js",
            "/assets/../index.html", "/assets/../../secret.js", "/assets/%2e%2e/index.html",
            "/assets/..%2findex.html", "/assets/app-B1_x%2ejs", "/assets//app-B1_x.js", "//meet",
            "/meet/x", "/client", "/pair", "/ws", "/mcp", "/oauth/token", "/api/auth/session",
            "/api/forge", "/api/forge/", "/api/forge/agent", "/api/forge/state/",
            "/api/forge/../forge/agent", "/api/forge/%73tate", "/API/forge/state",
            "http://127.0.0.1/api/forge/state", "/meet#x", "/api/forge/agent?/api/forge/state",
        ):  # fmt: skip
            for method, statuses in (("GET", (404,)), ("POST", (404, 405))):
                status, reply = await self.raw(method, path)
                self.assertIn(status, statuses, f"{method} {path}")
                self.assertNotIn(b"secret", reply)
        self.assertEqual(self.seen, [])

    async def test_forwards_only_token_and_json(self):
        for path in sorted(gateway.API_PATHS):
            status, headers, body = await self.post(
                path,
                data=b'{"taskId": "1"}',
                headers={
                    "Cookie": "session=1", "Origin": "https://evil.test", "X-Forwarded-For": "1.2.3.4",
                    "CF-Connecting-IP": "1.2.3.4", "User-Agent": "browser", "X-Forge-Meeting-Only": "0",
                },
            )  # fmt: skip
            self.assertEqual((status, body), (200, b'{"ok": true}'))
            for name in ("Set-Cookie", "X-Up", "Access-Control-Allow-Origin"):
                self.assertNotIn(name, headers)
            method, target, sent, sent_body = self.seen.pop()
            self.assertEqual((method, target, sent_body), ("POST", path, b'{"taskId": "1"}'))
            self.assertEqual(sent["Authorization"], AUTH["Authorization"])
            self.assertEqual(sent["X-Forge-Meeting-Only"], "1")
            self.assertLessEqual(
                {name.lower() for name in sent},
                {"host", "authorization", "content-type", "content-length", "accept",
                 "accept-encoding", "connection", "x-forge-meeting-only"},
            )  # fmt: skip

    async def test_rejects_bad_requests_before_upstream(self):
        big = b'"' + b"a" * gateway.MAX_REQUEST_BYTES + b'"'

        async def chunks():
            yield big

        cases = {
            "query": (400, await self.post("/api/forge/state?x=1")),
            "get": (405, await self.call("GET", "/api/forge/state", headers=AUTH)),
            "preflight": (405, await self.call("OPTIONS", "/api/forge/state")),
            "page post": (405, await self.call("POST", "/meet")),
            "no token": (401, await self.call("POST", "/api/forge/state", json={})),
            "basic": (401, await self.post(headers={"Authorization": "Basic abc"})),
            "spaced token": (401, await self.post(headers={"Authorization": "Bearer a b"})),
            "two tokens": (
                401,
                await self.call(
                    "POST", "/api/forge/state", json={},
                    headers=[("Authorization", "Bearer a"), ("Authorization", "Bearer b")],
                ),
            ),
            "form": (415, await self.post(headers={"Content-Type": "text/plain"})),
            "gzip": (415, await self.post(data=gzip.compress(b"{}"), headers={"Content-Encoding": "gzip"})),
            "empty": (400, await self.post(data=b"")),
            "syntax": (400, await self.post(data=b"{")),
            "nan": (400, await self.post(data=b"NaN")),
            "utf-8": (400, await self.post(data=b'"\xff"')),
            "nested": (400, await self.post(data=b"[" * 30000)),
            "large": (413, await self.post(data=big)),
            "large chunked": (413, await self.post(data=chunks())),
        }  # fmt: skip
        for name, (expected, (status, headers, _)) in cases.items():
            self.assertEqual(status, expected, name)
            self.assertNotIn("Access-Control-Allow-Origin", headers)
        self.assertEqual((await self.raw("POST", "/api/forge/state?"))[0], 400)
        self.assertEqual(self.seen, [])
        self.assertEqual((await self.raw("POST", "/api/forge/state"))[0], 200)
        status, _, _ = await self.post(data=b'"' + b"a" * (gateway.MAX_REQUEST_BYTES - 2) + b'"')
        self.assertEqual(status, 200)

    async def test_upstream_failures_stay_generic(self):
        replies = {
            "redirect": lambda: web.Response(status=307, headers={"Location": "/api/forge/agent"}),
            "crash": lambda: web.json_response({"stack": "secret"}, status=500),
            "html": lambda: web.Response(text="secret", content_type="text/html"),
            "huge": lambda: web.Response(
                body=b" " * (gateway.MAX_RESPONSE_BYTES + 1), content_type="application/json"
            ),
        }
        for name, reply in replies.items():
            self.seen.clear()
            self.reply = reply
            status, headers, body = await self.post()
            self.assertEqual((status, body), (502, b'{"error": "Forge is unavailable"}'), name)
            self.assertNotIn("Location", headers)
            self.assertEqual(len(self.seen), 1, name)
        self.reply = lambda: web.json_response({"error": "expired"}, status=401)
        status, _, body = await self.post()
        self.assertEqual((status, body), (401, b'{"error": "expired"}'))
        self.reply = lambda: web.Response(status=204)
        self.assertEqual((await self.post("/api/forge/logout"))[0], 204)

    async def test_page_survives_upstream_outage(self):
        server = await self.start(unused_port())
        self.assertEqual((await self.call("GET", "/meet", server))[0], 200)
        self.assertEqual((await self.post(server=server))[0], 502)

    async def test_requires_a_build(self):
        with self.assertRaises(ValueError):
            gateway.create_app(self.root / "nowhere", 1)
        (self.dist / "meet.html").unlink()
        with self.assertRaises(ValueError):
            gateway.create_app(self.dist, 1)


if __name__ == "__main__":
    unittest.main()
