import type {
  DisconnectReason,
  LocalTrack,
  LocalVideoTrack,
  Participant,
  RemoteVideoTrack,
  Room,
} from "livekit-client";

type LiveKit = typeof import("livekit-client");

export interface MeetingCredentials {
  readonly url: string;
  readonly token: string;
}

export interface MeetingPerson {
  readonly identity: string;
  readonly name: string;
  readonly speaking: boolean;
  readonly micOn: boolean;
  readonly local: boolean;
  readonly sharing: boolean;
}

export interface MeetingShare {
  readonly track: LocalVideoTrack | RemoteVideoTrack;
  readonly identity: string;
  readonly name: string;
  readonly local: boolean;
}

export type MeetingFailure =
  | { readonly kind: "credentials"; readonly cause: unknown }
  | {
      readonly kind:
        | "unreachable"
        | "notAllowed"
        | "connectionLost"
        | "duplicate"
        | "removed"
        | "ended"
        | "micDenied"
        | "micMissing"
        | "micBusy"
        | "micFailed"
        | "shareUnsupported"
        | "shareBlocked"
        | "shareFailed";
    };

export interface MeetingView {
  readonly phase: "idle" | "connecting" | "connected" | "reconnecting" | "error";
  readonly people: ReadonlyArray<MeetingPerson>;
  readonly agent: "absent" | "present" | "speaking" | "listening";
  readonly micOn: boolean;
  readonly sharing: boolean;
  readonly audioBlocked: boolean;
  readonly shares: ReadonlyArray<MeetingShare>;
  readonly failure: MeetingFailure | null;
}

export const IDLE_MEETING: MeetingView = {
  phase: "idle",
  people: [],
  agent: "absent",
  micOn: false,
  sharing: false,
  audioBlocked: false,
  shares: [],
  failure: null,
};

/** Percept-1 joins as its own participant next to the agent worker; both count as Forge. */
function isForge(participant: Participant) {
  return participant.isAgent || participant.identity.startsWith("percept-1");
}

function readRoom(livekit: LiveKit, room: Room, failure: MeetingFailure | null): MeetingView {
  const { ConnectionState, Track } = livekit;
  const self = room.localParticipant;
  const speaking = new Set(room.activeSpeakers.map((participant) => participant.identity));
  const remote = [...room.remoteParticipants.values()];
  const forge = remote.filter(isForge);
  const humans: Participant[] = [self, ...remote.filter((participant) => !isForge(participant))];
  const people = humans.map((participant) => ({
    identity: participant.identity,
    name: participant.name || participant.identity,
    speaking: speaking.has(participant.identity),
    micOn: participant.isMicrophoneEnabled,
    local: participant === self,
    sharing: participant.isScreenShareEnabled,
  }));
  const shares = humans.flatMap((participant, index): MeetingShare[] => {
    const publication = participant.getTrackPublication(Track.Source.ScreenShare);
    const person = people[index];
    if (!person || !publication?.videoTrack || publication.isMuted) return [];
    const { identity, name, local } = person;
    return [{ track: publication.videoTrack, identity, name, local }];
  });
  const listening =
    forge.some((participant) => participant.identity.startsWith("percept-1")) &&
    people.some((person) => person.identity === "client" && person.micOn);
  return {
    phase: room.state === ConnectionState.Reconnecting ? "reconnecting" : "connected",
    people,
    agent: forge.some((participant) => speaking.has(participant.identity))
      ? "speaking"
      : listening
        ? "listening"
        : forge.length > 0
          ? "present"
          : "absent",
    micOn: self.isMicrophoneEnabled,
    sharing: self.isScreenShareEnabled,
    audioBlocked: !room.canPlaybackAudio,
    shares,
    failure,
  };
}

function sameFields<T extends object>(a: T, b: T) {
  return (Object.keys(a) as Array<keyof T>).every((key) => Object.is(a[key], b[key]));
}

/** LiveKit reports speakers several times a second; equal views keep React from re-rendering. */
export function sameMeetingView(a: MeetingView, b: MeetingView) {
  return (
    a.phase === b.phase &&
    a.agent === b.agent &&
    a.micOn === b.micOn &&
    a.sharing === b.sharing &&
    a.audioBlocked === b.audioBlocked &&
    a.failure === b.failure &&
    a.shares.length === b.shares.length &&
    a.shares.every((share, index) => {
      const other = b.shares[index];
      return !!other && sameFields(share, other);
    }) &&
    a.people.length === b.people.length &&
    a.people.every((person, index) => {
      const other = b.people[index];
      return !!other && sameFields(person, other);
    })
  );
}

function errorName(cause: unknown) {
  return cause instanceof Error || cause instanceof DOMException ? cause.name : "";
}

function micFailure(cause: unknown): MeetingFailure {
  switch (errorName(cause)) {
    case "NotAllowedError":
      return { kind: "micDenied" };
    case "NotFoundError":
      return { kind: "micMissing" };
    case "NotReadableError":
      return { kind: "micBusy" };
    default:
      return { kind: "micFailed" };
  }
}

function shareFailure(cause: unknown): MeetingFailure | null {
  switch (errorName(cause)) {
    case "NotAllowedError":
      // Closing the picker rejects the same way; only Chromium's message names the OS block.
      return cause instanceof Error && cause.message.includes("by system")
        ? { kind: "shareBlocked" }
        : null;
    case "AbortError":
      return null;
    case "DeviceUnsupportedError":
      return { kind: "shareUnsupported" };
    default:
      return { kind: "shareFailed" };
  }
}

function disconnectFailure(
  livekit: LiveKit,
  reason: DisconnectReason | undefined,
): MeetingFailure | null {
  const { DisconnectReason: Reason } = livekit;
  switch (reason) {
    case Reason.CLIENT_INITIATED:
      return null;
    case Reason.DUPLICATE_IDENTITY:
      return { kind: "duplicate" };
    case Reason.PARTICIPANT_REMOVED:
      return { kind: "removed" };
    case Reason.ROOM_DELETED:
    case Reason.ROOM_CLOSED:
      return { kind: "ended" };
    default:
      return { kind: "connectionLost" };
  }
}

// On restricted Wi-Fi signaling can work while media stalls. LiveKit otherwise tries
// the same blocked path in each region before it returns control to the lobby.
async function connectMedia(room: Room, access: MeetingCredentials, relay: boolean) {
  let timedOut = false;
  const timer = window.setTimeout(
    () => {
      timedOut = true;
      void room.disconnect();
    },
    relay ? 20_000 : 6_000,
  );
  try {
    await room.connect(
      access.url,
      access.token,
      relay ? { rtcConfig: { iceTransportPolicy: "relay" } } : {},
    );
    return true;
  } catch (cause) {
    if (!timedOut) throw cause;
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

/** One attempt at being in a meeting. Once closed it never reports a view or captures again. */
export class MeetingSession {
  private livekit: LiveKit | null = null;
  private room: Room | null = null;
  private joined = false;
  private closed = false;
  private failure: MeetingFailure | null = null;
  private readonly captured = new Set<LocalTrack>();
  private readonly capturing = new Set<"mic" | "share">();
  private readonly onView: (view: MeetingView) => void;

  constructor(onView: (view: MeetingView) => void) {
    this.onView = onView;
  }

  async join(credentials: () => Promise<MeetingCredentials>, enableMic: boolean) {
    this.onView({ ...IDLE_MEETING, phase: "connecting" });
    // Loaded on join so the page does not ship LiveKit to people who never call.
    const [sdk, access] = await Promise.allSettled([import("livekit-client"), credentials()]);
    if (this.closed) return;
    if (access.status === "rejected") {
      return this.end({ kind: "credentials", cause: access.reason });
    }
    if (sdk.status === "rejected") return this.end({ kind: "unreachable" });

    const livekit = sdk.value;
    const room = new livekit.Room();
    this.livekit = livekit;
    this.room = room;
    this.listen(livekit, room);
    try {
      if (!(await connectMedia(room, access.value, false))) {
        if (this.closed) return;
        if (!(await connectMedia(room, access.value, true)))
          return this.end({ kind: "unreachable" });
      }
    } catch (cause) {
      const notAllowed =
        cause instanceof livekit.ConnectionError &&
        cause.reason === livekit.ConnectionErrorReason.NotAllowed;
      return this.end({ kind: notAllowed ? "notAllowed" : "unreachable" });
    }
    if (this.closed) {
      // A disconnect that ran before connect() took the room's lock did nothing.
      void room.disconnect();
      return;
    }
    this.joined = true;
    this.refresh();
    if (enableMic) await this.setMic(true);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const track of this.captured) track.stop();
    void this.room?.disconnect();
  }

  async toggleMic() {
    if (this.room) await this.setMic(!this.room.localParticipant.isMicrophoneEnabled);
  }

  async toggleShare() {
    const self = this.room?.localParticipant;
    if (!self) return;
    await this.capture("share", shareFailure, async () => {
      if (self.isScreenShareEnabled) await self.setScreenShareEnabled(false);
      else await this.publish(self.createScreenTracks({ audio: false }));
    });
  }

  async enableAudio() {
    // A refusal leaves `canPlaybackAudio` false, so the prompt to turn sound on stays.
    await this.room?.startAudio().catch(() => undefined);
    this.refresh();
  }

  private async setMic(on: boolean) {
    const self = this.room?.localParticipant;
    const source = this.livekit?.Track.Source.Microphone;
    if (!self || !source) return;
    await this.capture("mic", micFailure, async () => {
      if (!on || self.getTrackPublication(source)) await self.setMicrophoneEnabled(on);
      else await this.publish(self.createTracks({ audio: true }));
    });
  }

  private async capture(
    device: "mic" | "share",
    describe: (cause: unknown) => MeetingFailure | null,
    run: () => Promise<void>,
  ) {
    if (!this.joined || this.closed || this.capturing.has(device)) return;
    this.capturing.add(device);
    this.failure = null;
    try {
      await run();
    } catch (cause) {
      this.failure = describe(cause);
    }
    this.capturing.delete(device);
    this.refresh();
  }

  /**
   * `set*Enabled(true)` would keep the device open for up to 15 seconds when the browser's prompt is
   * answered after leaving, so the tracks are owned here between the prompt and the publish.
   */
  private async publish(request: Promise<LocalTrack[]>) {
    for (const track of await request) {
      if (this.closed || !this.room) {
        track.stop();
        continue;
      }
      this.captured.add(track);
      try {
        await this.room.localParticipant.publishTrack(track);
      } catch (cause) {
        this.captured.delete(track);
        track.stop();
        throw cause;
      }
    }
  }

  private listen(livekit: LiveKit, room: Room) {
    const { RoomEvent, Track } = livekit;
    const refresh = () => this.refresh();
    room
      .on(RoomEvent.TrackSubscribed, (track) => {
        // Only remote audio is ever played, so nobody hears themselves.
        if (track.kind === Track.Kind.Audio && !this.closed) track.attach();
        refresh();
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => {
        if (track.kind === Track.Kind.Audio) track.detach();
        refresh();
      })
      .on(RoomEvent.ConnectionStateChanged, refresh)
      .on(RoomEvent.ParticipantConnected, refresh)
      .on(RoomEvent.ParticipantDisconnected, refresh)
      .on(RoomEvent.ParticipantNameChanged, refresh)
      .on(RoomEvent.ActiveSpeakersChanged, refresh)
      .on(RoomEvent.TrackPublished, refresh)
      .on(RoomEvent.TrackUnpublished, refresh)
      .on(RoomEvent.LocalTrackPublished, refresh)
      .on(RoomEvent.LocalTrackUnpublished, (publication) => {
        if (publication.track) this.captured.delete(publication.track);
        refresh();
      })
      .on(RoomEvent.TrackMuted, refresh)
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.AudioPlaybackStatusChanged, refresh)
      .on(RoomEvent.Disconnected, (reason) => {
        // Before the join completes, the rejected connect() reports the outcome.
        if (this.joined) this.end(disconnectFailure(livekit, reason));
      });
  }

  private refresh() {
    const { livekit, room } = this;
    if (!livekit || !room || !this.joined || this.closed) return;
    if (room.state === livekit.ConnectionState.Disconnected) return;
    this.onView(readRoom(livekit, room, this.failure));
  }

  private end(failure: MeetingFailure | null) {
    if (this.closed) return;
    this.close();
    this.onView({ ...IDLE_MEETING, phase: failure ? "error" : "idle", failure });
  }
}
