import { useGT } from "gt-react";
import type { RemoteParticipant, Room } from "livekit-client";
import {
  MicIcon,
  MicOffIcon,
  MonitorUpIcon,
  PhoneIcon,
  PhoneOffIcon,
  Volume2Icon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";

type MeetingPhase = "idle" | "connecting" | "connected" | "error";

interface MeetingPeople {
  readonly forgePresent: boolean;
  readonly forgeSpeaking: boolean;
  readonly others: ReadonlyArray<{
    readonly identity: string;
    readonly name: string;
    readonly speaking: boolean;
  }>;
}

const NOBODY: MeetingPeople = { forgePresent: false, forgeSpeaking: false, others: [] };

// Loaded on Join so the client view does not ship LiveKit to people who never call.
const loadLiveKit = () => import("livekit-client");

/** Percept-1 joins as its own participant next to the agent worker; both count as Forge. */
function isForge(participant: RemoteParticipant) {
  return participant.isAgent || participant.identity.startsWith("percept-1");
}

function readPeople(room: Room): MeetingPeople {
  const speaking = new Set(room.activeSpeakers.map((participant) => participant.identity));
  const remote = [...room.remoteParticipants.values()];
  const forge = remote.filter(isForge);
  return {
    forgePresent: forge.length > 0,
    forgeSpeaking: forge.some((participant) => speaking.has(participant.identity)),
    others: remote
      .filter((participant) => !isForge(participant))
      .map((participant) => ({
        identity: participant.identity,
        name: participant.name || participant.identity,
        speaking: speaking.has(participant.identity),
      })),
  };
}

export function MeetingPanel({ url, token }: { readonly url: string; readonly token: string }) {
  const gt = useGT();
  const roomRef = useRef<Room | null>(null);
  const audioRef = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<MeetingPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [people, setPeople] = useState<MeetingPeople>(NOBODY);
  const [micOn, setMicOn] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaves the LiveKit room when the view unmounts
  useEffect(() => () => void roomRef.current?.disconnect(), []);

  function refresh(room: Room) {
    setPeople(readPeople(room));
    setMicOn(room.localParticipant.isMicrophoneEnabled);
    setSharing(room.localParticipant.isScreenShareEnabled);
    setAudioBlocked(!room.canPlaybackAudio);
  }

  async function join() {
    setPhase("connecting");
    setError(null);
    try {
      const { Room, RoomEvent, Track } = await loadLiveKit();
      const room = new Room();
      roomRef.current = room;
      const update = () => refresh(room);
      room
        .on(RoomEvent.TrackSubscribed, (track) => {
          if (track.kind === Track.Kind.Audio) audioRef.current?.append(track.attach());
        })
        .on(RoomEvent.TrackUnsubscribed, (track) => {
          for (const element of track.detach()) element.remove();
        })
        .on(RoomEvent.ParticipantConnected, update)
        .on(RoomEvent.ParticipantDisconnected, update)
        .on(RoomEvent.ActiveSpeakersChanged, update)
        .on(RoomEvent.LocalTrackPublished, update)
        .on(RoomEvent.LocalTrackUnpublished, update)
        .on(RoomEvent.TrackMuted, update)
        .on(RoomEvent.TrackUnmuted, update)
        .on(RoomEvent.AudioPlaybackStatusChanged, update)
        .on(RoomEvent.Disconnected, () => {
          if (roomRef.current !== room) return;
          roomRef.current = null;
          setPhase("idle");
          setPeople(NOBODY);
          setMicOn(false);
          setSharing(false);
        });
      await room.connect(url, token);
      await room.localParticipant.setMicrophoneEnabled(true);
      setPhase("connected");
      update();
    } catch (cause) {
      const room = roomRef.current;
      roomRef.current = null;
      void room?.disconnect();
      setPhase("error");
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function toggleMic() {
    const room = roomRef.current;
    if (!room) return;
    await room.localParticipant.setMicrophoneEnabled(!micOn);
    refresh(room);
  }

  async function toggleShare() {
    const room = roomRef.current;
    if (!room) return;
    // Rejects when the user closes the browser's screen picker; nothing to undo then.
    await room.localParticipant.setScreenShareEnabled(!sharing).catch(() => undefined);
    refresh(room);
  }

  async function enableAudio() {
    const room = roomRef.current;
    if (!room) return;
    await room.startAudio();
    refresh(room);
  }

  const connected = phase === "connected";
  const status = !connected
    ? phase === "connecting"
      ? gt`Joining…`
      : gt`Not in the meeting`
    : people.forgeSpeaking
      ? gt`Forge is speaking`
      : people.forgePresent
        ? gt`Forge is listening`
        : gt`Waiting for Forge to join…`;

  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground">
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "size-2 shrink-0 rounded-full",
            people.forgeSpeaking
              ? "bg-primary"
              : connected
                ? "bg-success"
                : "bg-muted-foreground/40",
          )}
        />
        <h2 className="text-sm font-semibold">{gt`Meeting`}</h2>
        <span className="min-w-0 truncate text-sm text-muted-foreground">{status}</span>
      </div>
      {connected && people.others.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {people.others.map((person) => (
            <li
              key={person.identity}
              className={cn(
                "rounded-full border px-2 py-0.5 text-xs",
                person.speaking ? "border-primary text-foreground" : "text-muted-foreground",
              )}
            >
              {person.name}
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {connected ? (
          <>
            <Button variant="outline" size="sm" onClick={() => void toggleMic()}>
              {micOn ? <MicIcon /> : <MicOffIcon />}
              {micOn ? gt`Mute` : gt`Unmute`}
            </Button>
            <Button
              variant={sharing ? "secondary" : "outline"}
              size="sm"
              onClick={() => void toggleShare()}
            >
              <MonitorUpIcon />
              {sharing ? gt`Stop sharing` : gt`Share screen`}
            </Button>
            {audioBlocked ? (
              <Button variant="outline" size="sm" onClick={() => void enableAudio()}>
                <Volume2Icon />
                {gt`Turn on sound`}
              </Button>
            ) : null}
            <Button
              variant="destructive-outline"
              size="sm"
              className="ml-auto"
              onClick={() => void roomRef.current?.disconnect()}
            >
              <PhoneOffIcon />
              {gt`Leave`}
            </Button>
          </>
        ) : (
          <Button size="sm" disabled={phase === "connecting"} onClick={() => void join()}>
            <PhoneIcon />
            {gt`Join meeting`}
          </Button>
        )}
      </div>
      <div ref={audioRef} hidden />
    </section>
  );
}
