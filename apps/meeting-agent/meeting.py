"""Print Forge client-view links that join a LiveKit meeting with the Forge agent.

    uv run meeting.py [room]

The links carry an 8-hour LiveKit token, so share them only with meeting participants.
"""

import os
import sys
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlencode

from dotenv import load_dotenv
from livekit import api

load_dotenv(Path(__file__).resolve().parent / ".env.local")


def token(identity: str, name: str, room: str) -> str:
    access = (
        api.AccessToken(os.environ["LIVEKIT_API_KEY"], os.environ["LIVEKIT_API_SECRET"])
        .with_identity(identity)
        .with_name(name)
        .with_ttl(timedelta(hours=8))
        .with_grants(api.VideoGrants(room_join=True, room=room))
    )
    # Without a name, any agent registered without one (such as `uv run agent.py dev`) joins.
    if agent_name := os.environ.get("FORGE_AGENT_NAME"):
        access = access.with_room_config(
            api.RoomConfiguration(agents=[api.RoomAgentDispatch(agent_name=agent_name)])
        )
    return access.to_jwt()


def main() -> None:
    room = sys.argv[1] if len(sys.argv) > 1 else "forge-meeting"
    web = os.environ["FORGE_WEB_URL"].rstrip("/")
    for identity, name in [("client", "Client"), ("developer", "Developer")]:
        query = {
            "preview": os.environ["FORGE_PREVIEW_URL"],
            "livekit": os.environ["LIVEKIT_URL"],
            "meeting": token(identity, name, room),
        }
        if tasks := os.environ.get("FORGE_TASKS_URL"):
            query["tasks"] = tasks
        print(f"{name}:\n{web}/client?{urlencode(query)}\n")


if __name__ == "__main__":
    main()
