import type { ForgeMeetingState } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { AudioLinesIcon, ChevronRightIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { meetingApi } from "./meetingApi";
import { Avatar, JoinControls, type MeetingMedia } from "./MeetingPanel";

interface LobbyProps {
  readonly state: ForgeMeetingState;
  readonly token: string;
  readonly media: MeetingMedia;
  readonly developer: boolean;
  readonly compact: boolean;
  readonly onRequests: () => void;
}

export function Roster({ state }: { readonly state: ForgeMeetingState }) {
  const gt = useGT();
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-2">
      {state.participants
        .filter((person) => person.identity !== state.self)
        .map((person) => (
          <li key={person.identity} className="flex items-center gap-2">
            <div className="relative">
              <Avatar identity={person.identity} name={person.name} />
              <span
                className={cn(
                  "absolute -right-0.5 bottom-0 size-2.5 rounded-full border-2 border-card",
                  person.inCall
                    ? "bg-success"
                    : person.online
                      ? "bg-warning"
                      : "bg-muted-foreground/50",
                )}
              />
            </div>
            <div className="flex min-w-0 flex-col">
              <span className="max-w-36 truncate text-sm font-medium">{person.name}</span>
              <span className="text-xs text-muted-foreground">
                {person.inCall ? gt`In the meeting` : person.online ? gt`Online` : gt`Invited`}
              </span>
            </div>
          </li>
        ))}
    </ul>
  );
}

export function MeetingLobby({ state, token, media, developer, compact, onRequests }: LobbyProps) {
  const gt = useGT();
  const here = state.participants.some((person) => person.identity !== state.self && person.inCall);
  const credentials = () => meetingApi.join(token);
  if (developer || compact) {
    return (
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-card px-4 py-3 sm:px-6">
        <Roster state={state} />
        <JoinControls media={media} credentials={credentials} muted={developer} />
      </div>
    );
  }
  return (
    <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto scrollbar-gutter-both bg-muted/40 p-5">
      <section className="flex w-full max-w-[28rem] flex-col items-center gap-6 rounded-2xl border bg-card p-6 text-center shadow-sm sm:p-9">
        <div className="grid size-14 place-items-center rounded-2xl bg-warning/10 text-warning-foreground">
          <AudioLinesIcon className="size-7" />
        </div>
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">{state.title}</h1>
          <p className="text-sm text-muted-foreground">
            {here ? gt`The team is ready for you.` : gt`You can join before the team arrives.`}
          </p>
        </div>
        <Roster state={state} />
        <div className="w-full border-t pt-5 text-sm leading-relaxed text-muted-foreground">
          {gt`Forge uses your microphone and shared screen to turn feedback into requests for the team.`}
        </div>
        <JoinControls media={media} credentials={credentials} muted={false} />
        {(state.tasks.some((task) => task.status !== "dismissed") || state.summary) && (
          <Button variant="ghost" size="sm" onClick={onRequests}>
            {gt`Review requests`}
            <ChevronRightIcon />
          </Button>
        )}
      </section>
    </div>
  );
}
