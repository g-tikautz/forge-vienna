"""Loopback gateway that exposes only the Forge meeting page and its API to a tunnel."""

import argparse
import asyncio
import json
import logging
import re
from pathlib import Path

from aiohttp import ClientError, ClientSession, ClientTimeout, DummyCookieJar, TCPConnector, web

LOOPBACK = "127.0.0.1"
MAX_REQUEST_BYTES = 32 * 1024
MAX_RESPONSE_BYTES = 8 * 1024 * 1024
BODY_TIMEOUT_SECONDS = 10
UPSTREAM_TIMEOUT_SECONDS = 60

API_PATHS = frozenset(
    f"/api/forge/{name}"
    for name in ("login", "logout", "state", "join", "action", "preview", "claude", "workspace")
)
PAGE_PATHS = frozenset({"/meet", "/meet/"})
ASSET_PATH = re.compile(r"/assets/[A-Za-z0-9_@~-][A-Za-z0-9_@~.-]*")
BEARER = re.compile(r"Bearer [A-Za-z0-9._~+/-]{1,4096}={0,2}", re.IGNORECASE)

CONTENT_TYPES = {
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
}

DIST = web.AppKey("dist", Path)
UPSTREAM = web.AppKey("upstream", str)
CLIENT = web.AppKey("client", ClientSession)


# Static site previews inherit this policy, and need inline CSS but no scripts.
DEFAULT_POLICY = (
    "default-src 'none'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; "
    "font-src 'self' data:; "
    "media-src 'self' blob:; "
    "worker-src 'self' blob:; "
    "connect-src 'self' https://*.livekit.cloud wss://*.livekit.cloud; "
    "frame-src 'self'; "
    "frame-ancestors 'none'; "
    "base-uri 'none'; "
    "form-action 'self'; "
    "object-src 'none'"
)


async def secure_headers(_request: web.Request, response: web.StreamResponse) -> None:
    response.headers["Server"] = "forge"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Permissions-Policy"] = (
        "camera=(), geolocation=(), microphone=(self), display-capture=(self)"
    )
    response.headers.setdefault("Content-Security-Policy", DEFAULT_POLICY)
    response.headers.setdefault("Cache-Control", "no-store")


def failure(status: int, message: str, headers: dict[str, str] | None = None) -> web.Response:
    return web.json_response({"error": message}, status=status, headers=headers)


def static_file(dist: Path, path: str) -> Path | None:
    candidate = dist / path.lstrip("/")
    if ".map" in (suffix.lower() for suffix in candidate.suffixes):
        return None
    try:
        # An equal resolved path means no component is a symlink.
        if candidate.resolve(strict=True) != candidate or not candidate.is_file():
            return None
    except (OSError, RuntimeError):
        return None
    return candidate


def serve_static(request: web.Request, path: str) -> web.StreamResponse:
    page = path in PAGE_PATHS
    file = static_file(request.app[DIST], "/meet.html" if page else path)
    if file is None or (not page and file.suffix not in CONTENT_TYPES):
        return failure(404, "Not found")
    if page:
        return web.FileResponse(file, headers={"Content-Type": "text/html; charset=utf-8"})
    response = web.FileResponse(
        file,
        headers={
            "Content-Type": CONTENT_TYPES[file.suffix],
            "Cache-Control": "public, max-age=31536000, immutable",
        },
    )
    if file.suffix in (".js", ".css"):
        response.enable_compression()
        response.headers["Vary"] = "Accept-Encoding"
    return response


def reject_constant(_value: str) -> None:
    raise ValueError


async def forward(request: web.Request, path: str) -> web.StreamResponse:
    authorization = request.headers.getall("Authorization", [])
    if len(authorization) != 1 or not BEARER.fullmatch(authorization[0]):
        return failure(401, "Unauthorized", {"WWW-Authenticate": "Bearer"})
    # aiohttp inflates encoded bodies, so refuse them instead of bounding the result.
    if request.content_type != "application/json" or "Content-Encoding" in request.headers:
        return failure(415, "Expected JSON")
    try:
        body = await asyncio.wait_for(request.read(), BODY_TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        return failure(408, "Request timed out", {"Connection": "close"})
    except web.HTTPRequestEntityTooLarge:
        return failure(413, "Request too large", {"Connection": "close"})
    if len(body) > MAX_REQUEST_BYTES:
        return failure(413, "Request too large")
    try:
        json.loads(body.decode("utf-8"), parse_constant=reject_constant)
    except (ValueError, RecursionError):
        return failure(400, "Invalid JSON")

    try:
        async with request.app[CLIENT].post(
            request.app[UPSTREAM] + path,
            data=body,
            headers={
                "Authorization": authorization[0],
                "Content-Type": "application/json",
                "Accept": "application/json",
                "Accept-Encoding": "identity",
                "X-Forge-Meeting-Only": "1",
            },
            skip_auto_headers={"User-Agent"},
            allow_redirects=False,
        ) as upstream:
            if upstream.status == 204:
                return web.Response(status=204)
            if not (200 <= upstream.status < 300 or 400 <= upstream.status < 500):
                return failure(502, "Forge is unavailable")
            if upstream.content_type != "application/json":
                return failure(502, "Forge is unavailable")
            payload = bytearray()
            async for chunk in upstream.content.iter_chunked(64 * 1024):
                payload += chunk
                if len(payload) > MAX_RESPONSE_BYTES:
                    return failure(502, "Forge is unavailable")
            return web.Response(
                status=upstream.status, body=bytes(payload), content_type="application/json"
            )
    except (ClientError, asyncio.TimeoutError, OSError):
        return failure(502, "Forge is unavailable")


async def dispatch(request: web.Request) -> web.StreamResponse:
    # Match the undecoded path, so no encoded spelling reaches a route.
    path, query_mark, _ = request.raw_path.partition("?")
    if path in API_PATHS:
        if query_mark:
            return failure(400, "Query strings are not allowed")
        if request.method != "POST":
            return failure(405, "Method not allowed", {"Allow": "POST"})
        return await forward(request, path)

    is_static = ASSET_PATH.fullmatch(path)
    if path != "/" and path not in PAGE_PATHS and not is_static:
        return failure(404, "Not found")
    if request.method not in ("GET", "HEAD"):
        return failure(405, "Method not allowed", {"Allow": "GET, HEAD"})
    if path == "/":
        return web.Response(status=302, headers={"Location": "/meet"})
    return serve_static(request, path)


async def handle(request: web.Request) -> web.StreamResponse:
    try:
        return await dispatch(request)
    except Exception:  # noqa: BLE001 -- never log a traceback containing a token or meeting text
        return failure(500, "Internal error")


async def upstream_client(app: web.Application):
    async with ClientSession(
        # A reused connection the server just closed would fail a POST that cannot be retried.
        connector=TCPConnector(force_close=True),
        cookie_jar=DummyCookieJar(),
        timeout=ClientTimeout(total=UPSTREAM_TIMEOUT_SECONDS, connect=5),
        trust_env=False,
    ) as client:
        app[CLIENT] = client
        yield


def create_app(dist: Path, server_port: int) -> web.Application:
    dist = dist.resolve()
    if static_file(dist, "/meet.html") is None:
        raise ValueError(f"No meeting build in {dist}. Run vp build --mode meeting in apps/web.")
    app = web.Application(client_max_size=MAX_REQUEST_BYTES)
    app[DIST] = dist
    app[UPSTREAM] = f"http://{LOOPBACK}:{server_port}"
    app.cleanup_ctx.append(upstream_client)
    app.on_response_prepare.append(secure_headers)
    app.router.add_route("*", "/{path:.*}", handle)
    return app


def port_number(value: str) -> int:
    port = int(value)
    if not 1 <= port <= 65535:
        raise ValueError
    return port


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server-port", type=port_number, default=3773, help="Forge server port")
    parser.add_argument("--port", type=port_number, default=8790, help="port to listen on")
    parser.add_argument(
        "--dist",
        type=Path,
        default=Path(__file__).resolve().parent / "dist",
        help="built web app",
    )
    args = parser.parse_args()
    if args.port == args.server_port:
        parser.error("--port and --server-port must differ")
    try:
        app = create_app(args.dist, args.server_port)
    except ValueError as error:
        parser.error(str(error))
    # aiohttp logs malformed requests verbatim, headers included.
    logging.getLogger("aiohttp").setLevel(logging.CRITICAL + 1)
    logging.getLogger("aiohttp.server").disabled = True
    print(f"Forge meeting gateway: http://{LOOPBACK}:{args.port}/meet", flush=True)
    web.run_app(app, host=LOOPBACK, port=args.port, access_log=None, print=None)


if __name__ == "__main__":
    main()
