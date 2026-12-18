"""Set up a private Forge meeting and print its invites.

uv run meeting.py setup --base-dir <absolute Forge home> [--room name]
uv run meeting.py invite client --base-dir <absolute Forge home>
uv run meeting.py links [room]      # legacy links that carry an 8-hour LiveKit token
"""

import argparse
import hashlib
import json
import os
import secrets
import sys
import tempfile
import time
from collections.abc import Mapping
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlencode, urlsplit

from dotenv import load_dotenv
from livekit import api

CONFIG_FILE = "forge-meeting.json"
INVITES_FILE = "forge-invites.json"
DEVELOPERS = ("gregor", "david")
INVITEES = (*DEVELOPERS, "client", "agent")
COMMANDS = ("setup", "invite", "demo", "links")
LOOPBACK_HOSTS = ("localhost", "127.0.0.1", "::1")


class MeetingError(Exception):
    """A setup problem to show the operator. Messages never contain setting values."""


def web_origin(setting: str, value: str) -> str:
    """Codes travel to this origin, so it must be https unless it is this machine."""
    try:
        url = urlsplit(value.strip())
        _ = url.port
    except ValueError:
        raise MeetingError(f"{setting} is not a valid URL.") from None
    if url.username or url.password or url.path not in ("", "/") or url.query or url.fragment:
        raise MeetingError(f"{setting} must be an origin only, such as https://forge.example.com.")
    if not url.hostname or not (
        url.scheme == "https" or (url.scheme == "http" and url.hostname in LOOPBACK_HOSTS)
    ):
        raise MeetingError(f"{setting} must use https, or http on localhost.")
    return f"{url.scheme}://{url.netloc}"


def private_home(value: str) -> Path:
    path = Path(value)
    if not path.is_absolute():
        raise MeetingError("--base-dir must be an absolute path.")
    path = path.resolve()
    live = (Path.home() / ".t3").resolve()
    for parent in (path, *path.parents):
        # samefile also catches other spellings on case-insensitive disks.
        if parent == live or (parent.exists() and live.exists() and parent.samefile(live)):
            raise MeetingError(
                "--base-dir is inside ~/.t3, the live install. Use an isolated home."
            )
    return path


def required(env: Mapping[str, str], name: str) -> str:
    if value := env.get(name, "").strip():
        return value
    raise MeetingError(f"Set {name}.")


def developer_agent(env: Mapping[str, str], identity: str) -> dict[str, str]:
    """The developer's coding agent; unset values are left for the server to choose."""
    prefix = f"FORGE_{identity.upper()}"
    shared_provider = env.get("FORGE_PROVIDER", "").strip()
    provider = env.get(f"{prefix}_PROVIDER", "").strip() or shared_provider
    model = env.get(f"{prefix}_MODEL", "").strip()
    if not model:
        model = env.get("FORGE_MODEL", "").strip()
        if model and shared_provider and provider != shared_provider:
            raise MeetingError(
                f"Set {prefix}_MODEL too: FORGE_MODEL belongs to FORGE_PROVIDER, "
                f"and {prefix}_PROVIDER is different."
            )
    return {
        **({"providerId": provider} if provider else {}),
        **({"model": model} if model else {}),
    }


def build_meeting(args: argparse.Namespace, env: Mapping[str, str]) -> tuple[dict, dict]:
    """The server's config, which holds only code hashes, and the raw codes to hand out."""
    livekit = {
        "url": required(env, "LIVEKIT_URL"),
        "apiKey": required(env, "LIVEKIT_API_KEY"),
        "apiSecret": required(env, "LIVEKIT_API_SECRET"),
    }
    if urlsplit(livekit["url"]).scheme not in ("wss", "ws"):
        raise MeetingError("LIVEKIT_URL must start with wss:// or ws://.")
    agent_name = (
        args.agent_name or env.get("FORGE_AGENT_NAME") or env.get("LIVEKIT_AGENT_NAME") or ""
    ).strip()
    if agent_name:
        livekit["agentName"] = agent_name
    if args.hours <= 0:
        raise MeetingError("--hours must be greater than 0.")

    room = args.room.strip() if args.room is not None else f"forge-{secrets.token_hex(8)}"
    if not room or len(room) > 128:
        raise MeetingError("--room must have 1 to 128 characters.")
    title = args.title.strip()
    names = {
        "gregor": args.gregor_name.strip(),
        "david": args.david_name.strip(),
        "client": args.client_name.strip(),
    }
    if not title or not all(names.values()):
        raise MeetingError("--title and the participant names must not be empty.")
    project_id = (args.project_id or "").strip() or required(env, "FORGE_PROJECT_ID")
    base_branch = (args.base_branch or env.get("FORGE_BASE_BRANCH") or "").strip() or "main"

    codes = {identity: secrets.token_urlsafe(32) for identity in INVITEES}
    hashes = {name: hashlib.sha256(code.encode()).hexdigest() for name, code in codes.items()}
    members = [
        {
            "identity": identity,
            "name": name,
            "role": "developer" if identity in DEVELOPERS else "client",
            "codeHash": hashes[identity],
            **(developer_agent(env, identity) if identity in DEVELOPERS else {}),
        }
        for identity, name in names.items()
    ]
    config = {
        "room": room,
        "title": title,
        "projectId": project_id,
        "baseBranch": base_branch,
        "expiresAt": int((time.time() + args.hours * 3600) * 1000),
        "livekit": livekit,
        "members": members,
        "agentHash": hashes["agent"],
    }
    if args.demo:
        enable_demo(config)
    return config, {**codes, "room": room}


def enable_demo(config: dict) -> None:
    if not any(
        member.get("identity") == "gregor"
        and member.get("role") == "developer"
        and member.get("providerId")
        and member.get("model", "").startswith("grok-")
        for member in config["members"]
    ):
        raise MeetingError("Demo mode requires a Grok model configured for Gregor.")
    config["demoMode"] = True


def write_private(home: Path, files: Mapping[str, dict], *, replace: bool) -> None:
    existing = [name for name in files if os.path.lexists(home / name)]
    if existing and not replace:
        raise MeetingError(
            f"{' and '.join(existing)} already in {home}. "
            "Pass --replace to overwrite; every earlier invite then stops working."
        )
    home.mkdir(parents=True, exist_ok=True, mode=0o700)
    staged: list[tuple[str, Path]] = []
    try:
        for name, content in files.items():
            # mkstemp creates the file with mode 0600, so it is never readable by others.
            descriptor, temporary = tempfile.mkstemp(prefix=f".{name}.", dir=home)
            staged.append((temporary, home / name))
            with os.fdopen(descriptor, "w", encoding="utf-8") as file:
                json.dump(content, file, indent=2)
                file.write("\n")
        for temporary, target in staged:
            os.replace(temporary, target)
    finally:
        for temporary, _ in staged:
            Path(temporary).unlink(missing_ok=True)


def read_private(home: Path, name: str) -> dict:
    try:
        content = json.loads((home / name).read_text(encoding="utf-8"))
    except OSError:
        raise MeetingError(f"Cannot read {home / name}. Run `meeting.py setup` first.") from None
    except ValueError:
        raise MeetingError(f"{home / name} is not valid JSON.") from None
    if not isinstance(content, dict):
        raise MeetingError(f"{home / name} is not a JSON object.")
    return content


def setup(args: argparse.Namespace, env: Mapping[str, str]) -> None:
    home = private_home(args.base_dir)
    config, invites = build_meeting(args, env)
    write_private(home, {CONFIG_FILE: config, INVITES_FILE: invites}, replace=args.replace)
    print(
        f"Meeting config:  {home / CONFIG_FILE}\n"
        f"Private invites: {home / INVITES_FILE}\n\n"
        "Both files hold secrets. Do not commit or share them.\n"
        "Print one invite at a time and send it only to that person:\n"
        f"  uv run meeting.py invite <gregor|david|client> --base-dir '{home}'\n"
        f"Start the agent on this machine with FORGE_MEETING_HOME='{home}' "
        "and FORGE_MEETING_URL set."
    )


def invite(args: argparse.Namespace, env: Mapping[str, str]) -> None:
    home = private_home(args.base_dir)
    if args.identity == "agent" and not args.code:
        raise MeetingError("The agent has no invite link. Pass --code to print its token.")
    code = read_private(home, INVITES_FILE).get(args.identity)
    if not isinstance(code, str) or not code:
        raise MeetingError(f"{home / INVITES_FILE} has no code for {args.identity}.")
    if args.code:
        print(code)
        return
    web = web_origin("FORGE_WEB_URL", args.web_url or required(env, "FORGE_WEB_URL"))
    print(f"{web}/meet#{code}")


def demo(args: argparse.Namespace, _env: Mapping[str, str]) -> None:
    home = private_home(args.base_dir)
    config = read_private(home, CONFIG_FILE)
    if args.mode == "on":
        enable_demo(config)
    else:
        config.pop("demoMode", None)
    write_private(home, {CONFIG_FILE: config}, replace=True)
    print(f"Demo mode: {args.mode}. Existing invites are unchanged.")


def token(identity: str, name: str, room: str, env: Mapping[str, str]) -> str:
    access = (
        api.AccessToken(required(env, "LIVEKIT_API_KEY"), required(env, "LIVEKIT_API_SECRET"))
        .with_identity(identity)
        .with_name(name)
        .with_ttl(timedelta(hours=8))
        .with_grants(api.VideoGrants(room_join=True, room=room))
    )
    # Without a name, any agent registered without one (such as `uv run agent.py dev`) joins.
    if agent_name := env.get("FORGE_AGENT_NAME"):
        access = access.with_room_config(
            api.RoomConfiguration(agents=[api.RoomAgentDispatch(agent_name=agent_name)])
        )
    return access.to_jwt()


def links(args: argparse.Namespace, env: Mapping[str, str]) -> None:
    web = required(env, "FORGE_WEB_URL").rstrip("/")
    for identity, name in [("client", "Client"), ("developer", "Developer")]:
        query = {
            "preview": required(env, "FORGE_PREVIEW_URL"),
            "livekit": required(env, "LIVEKIT_URL"),
            "meeting": token(identity, name, args.room, env),
        }
        if tasks := env.get("FORGE_TASKS_URL"):
            query["tasks"] = tasks
        print(f"{name}:\n{web}/client?{urlencode(query)}\n")


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(
        description="Set up a private Forge meeting and print its invites."
    )
    commands = root.add_subparsers(dest="command", required=True)

    create = commands.add_parser("setup", help="write the meeting config and private invites")
    create.add_argument("--base-dir", required=True, help="absolute path of an isolated Forge home")
    create.add_argument("--room", help="LiveKit room name (default: random)")
    create.add_argument("--title", default="Forge meeting")
    create.add_argument("--project-id", help="default: FORGE_PROJECT_ID")
    create.add_argument("--base-branch", help="default: FORGE_BASE_BRANCH, then main")
    create.add_argument("--agent-name", help="default: FORGE_AGENT_NAME, then LIVEKIT_AGENT_NAME")
    create.add_argument("--hours", type=float, default=8, help="hours until the meeting expires")
    create.add_argument("--gregor-name", default="Gregor")
    create.add_argument("--david-name", default="David")
    create.add_argument("--client-name", default="Client")
    create.add_argument("--demo", action="store_true", help="enable judge view and automatic Grok workflow")
    create.add_argument(
        "--replace", action="store_true", help="overwrite the files and revoke earlier invites"
    )
    create.set_defaults(run=setup)

    show = commands.add_parser("invite", help="print one private invite")
    show.add_argument("identity", choices=INVITEES)
    show.add_argument("--base-dir", required=True, help="the Forge home passed to setup")
    show.add_argument("--web-url", help="default: FORGE_WEB_URL")
    show.add_argument("--code", action="store_true", help="print the raw code instead of a link")
    show.set_defaults(run=invite)

    mode = commands.add_parser("demo", help="change demo mode without replacing invites")
    mode.add_argument("mode", choices=("on", "off"))
    mode.add_argument("--base-dir", required=True, help="the Forge home passed to setup")
    mode.set_defaults(run=demo)

    legacy = commands.add_parser("links", help="print legacy links that carry a LiveKit token")
    legacy.add_argument("room", nargs="?", default="forge-meeting")
    legacy.set_defaults(run=links)
    return root


def main(argv: list[str] | None = None) -> None:
    argv = list(sys.argv[1:] if argv is None else argv)
    # `meeting.py [room]` printed the legacy links before subcommands existed.
    if not argv or (argv[0] not in COMMANDS and not argv[0].startswith("-")):
        argv.insert(0, "links")
    args = parser().parse_args(argv)
    load_dotenv(Path(__file__).resolve().parent / ".env.local")
    try:
        args.run(args, os.environ)
    except MeetingError as error:
        sys.exit(f"error: {error}")


if __name__ == "__main__":
    main()
