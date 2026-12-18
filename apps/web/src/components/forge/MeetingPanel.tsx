import { useGT } from "gt-react";
import {
  AudioLinesIcon,
  MicIcon,
  MicOffIcon,
  MonitorOffIcon,
  MonitorUpIcon,
  PhoneIcon,
  PhoneOffIcon,
  Volume2Icon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { ForgeMark } from "./ForgeMark";
import { ScreenShare } from "./ScreenShare";
import { useMeetingMedia } from "./useMeetingMedia";

export type MeetingMedia = ReturnType<typeof useMeetingMedia>;

export function Avatar({
  name,
  identity,
  active,
}: {
  readonly name: string;
  readonly identity: string;
  readonly active?: boolean;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold uppercase",
        identity === "gregor"
          ? "bg-warning/15 text-warning-foreground"
          : identity === "david"
            ? "bg-info/15 text-info-foreground"
            : "bg-success/15 text-success-foreground",
        active && "ring-2 ring-success ring-offset-2 ring-offset-background",
      )}
    >
      {name.slice(0, 1)}
    </span>
  );
}

export function MeetingPeople({
  media,
  onScreen,
  showingScreen = true,
}: {
  readonly media: MeetingMedia;
  readonly onScreen?: () => void;
  readonly showingScreen?: boolean;
}) {
  const gt = useGT();
  return (
    <div className="flex min-w-0 items-center gap-4 overflow-x-auto py-1 ps-1">
      {media.people.map((person) => (
        <span
          key={person.identity}
          className="flex shrink-0 items-center gap-1.5 text-sm font-medium"
        >
          <Avatar name={person.name} identity={person.identity} active={person.speaking} />
          <span className="max-w-32 truncate">{person.local ? gt`You` : person.name}</span>
          {person.sharing && (
            <Button
              size="icon-sm"
              variant={
                showingScreen && media.share?.identity === person.identity
                  ? "secondary"
                  : "ghost-muted"
              }
              aria-pressed={showingScreen && media.share?.identity === person.identity}
              aria-label={
                person.local
                  ? gt`Your shared screen`
                  : gt`Screen shared by ${{ name: person.name }}`
              }
              title={gt`Sharing screen`}
              disabled={!media.shares.some((share) => share.identity === person.identity)}
              onClick={() => {
                media.selectPresenter(person.identity);
                onScreen?.();
              }}
            >
              <MonitorUpIcon className="text-success-foreground" />
            </Button>
          )}
          {!person.micOn && (
            <MicOffIcon className="size-3.5 text-muted-foreground" aria-label={gt`Muted`} />
          )}
        </span>
      ))}
    </div>
  );
}

export function MeetingAssistant({
  agent: presence,
  enabled = true,
}: {
  readonly agent: MeetingMedia["agent"];
  readonly enabled?: boolean | undefined;
}) {
  const gt = useGT();
  const agent = enabled ? presence : "absent";
  const status = !enabled
    ? gt`Forge AI is off`
    : agent === "speaking"
      ? gt`Speaking`
      : agent === "listening"
        ? gt`Listening to the client`
        : agent === "present"
          ? gt`In the meeting`
          : gt`Not in the meeting`;
  return (
    <span role="group" aria-label={gt`AI assistant`} className="flex shrink-0 items-center gap-2">
      <ForgeMark className={cn("size-6", agent === "absent" && "opacity-40 grayscale")} />
      <span className="flex flex-col">
        <span className="text-xs font-semibold">{gt`Forge AI`}</span>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          <span
            className={cn(
              "size-2 rounded-full",
              agent === "absent"
                ? "bg-muted-foreground/50"
                : agent === "speaking"
                  ? "bg-info"
                  : "bg-success",
            )}
          />
          {status}
        </span>
      </span>
    </span>
  );
}

export function MediaNotice({ media }: { readonly media: MeetingMedia }) {
  const gt = useGT();
  const message = media.phase === "reconnecting" ? gt`Reconnecting…` : media.error;
  if (!message && !media.audioBlocked) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-2 bg-warning-surface px-4 py-2 text-sm text-warning-foreground"
    >
      {message}
      {media.audioBlocked && (
        <Button size="sm" variant="outline" onClick={() => void media.enableAudio()}>
          <Volume2Icon />
          {gt`Turn on sound`}
        </Button>
      )}
    </div>
  );
}

export function JoinControls({
  media,
  credentials,
  muted,
}: {
  readonly media: MeetingMedia;
  readonly credentials: Parameters<MeetingMedia["join"]>[0];
  readonly muted: boolean;
}) {
  const gt = useGT();
  const [enableMic, setEnableMic] = useState(!muted);
  if (media.phase === "connecting") {
    return (
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        {gt`Joining…`}
        <Button variant="outline" onClick={media.leave}>{gt`Cancel`}</Button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <Button
        size="lg"
        variant="outline"
        aria-pressed={enableMic}
        onClick={() => setEnableMic(!enableMic)}
      >
        {enableMic ? <MicIcon /> : <MicOffIcon />}
        {enableMic ? gt`Mic on` : gt`Mic off`}
      </Button>
      <Button size="lg" onClick={() => void media.join(credentials, enableMic)}>
        <PhoneIcon />
        {gt`Join meeting`}
      </Button>
    </div>
  );
}

export function CallControls({ media }: { readonly media: MeetingMedia }) {
  const gt = useGT();
  const mic = media.micOn ? gt`Mute` : gt`Unmute`;
  const share = media.sharing ? gt`Stop sharing` : gt`Share screen`;
  return (
    <div className="flex shrink-0 items-center justify-center gap-2">
      <Button
        size="lg"
        variant={media.micOn ? "outline" : "secondary"}
        aria-label={mic}
        onClick={() => void media.toggleMic()}
      >
        {media.micOn ? <MicIcon /> : <MicOffIcon />}
        <span className="hidden sm:inline">{mic}</span>
      </Button>
      <Button
        size="lg"
        variant={media.sharing ? "default" : "outline"}
        aria-label={share}
        onClick={() => void media.toggleShare()}
      >
        {media.sharing ? <MonitorOffIcon /> : <MonitorUpIcon />}
        <span className="hidden sm:inline">{share}</span>
      </Button>
      <Button size="lg" variant="destructive" onClick={media.leave}>
        <PhoneOffIcon />
        {gt`Leave`}
      </Button>
    </div>
  );
}

export function MeetingPanel({ url, token }: { readonly url: string; readonly token: string }) {
  const gt = useGT();
  const media = useMeetingMedia();
  const live = media.phase === "connected" || media.phase === "reconnecting";
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <AudioLinesIcon className="size-4" />
        {gt`Meeting`}
      </h2>
      <MediaNotice media={media} />
      {live ? (
        <>
          <MeetingPeople media={media} />
          <MeetingAssistant agent={media.agent} />
          {media.share && (
            <div className="aspect-video overflow-hidden rounded-lg bg-black">
              <ScreenShare share={media.share} />
            </div>
          )}
          <CallControls media={media} />
        </>
      ) : (
        <JoinControls
          media={media}
          credentials={() => Promise.resolve({ url, token })}
          muted={false}
        />
      )}
    </section>
  );
}
