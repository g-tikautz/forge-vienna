import type { ForgeActivity, ForgeMeetingState, ForgeTask } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  AudioLinesIcon,
  BotIcon,
  ClipboardListIcon,
  ExternalLinkIcon,
  FilePenLineIcon,
  HistoryIcon,
  MicIcon,
  PlayIcon,
  TerminalIcon,
  TriangleAlertIcon,
  Volume2Icon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import type { MeetingMedia } from "./MeetingPanel";
import { TaskBadge, useActivityLabels } from "./MeetingTasks";

type AssistantKind = NonNullable<ForgeMeetingState["assistantLog"]>[number]["kind"];

interface Entry {
  readonly key: string;
  readonly at: number;
  readonly kind: AssistantKind | ForgeActivity["kind"];
  readonly actor: string | null;
  readonly text: string;
  readonly task?: ForgeTask;
}

const icons = {
  joined: BotIcon,
  left: BotIcon,
  heard: MicIcon,
  said: Volume2Icon,
  error: TriangleAlertIcon,
  requested: ClipboardListIcon,
  started: PlayIcon,
  startFailed: TriangleAlertIcon,
  command: TerminalIcon,
  message: BotIcon,
  file: FilePenLineIcon,
  assigned: HistoryIcon,
  shared: HistoryIcon,
  approved: HistoryIcon,
  published: HistoryIcon,
  reopened: HistoryIcon,
  dismissed: HistoryIcon,
  restored: HistoryIcon,
} as const;

/** Newest first: the list is drawn in reverse so it stays pinned to the latest entry. */
export function consoleEntries(state: ForgeMeetingState): Entry[] {
  const assistant = (state.assistantLog ?? []).map((entry, index) => ({
    ...entry,
    key: `assistant-${entry.at}-${index}`,
    actor: null,
  }));
  const tasks = state.tasks.flatMap((task) =>
    (task.developer?.activity ?? task.observer?.activity ?? []).map(
      ({ at, kind, actor, detail }, index) => ({
        key: `${task.id}-${at}-${kind}-${index}`,
        at,
        kind,
        actor,
        text: detail,
        task,
      }),
    ),
  );
  return [...assistant, ...tasks].toSorted((a, b) => b.at - a.at).slice(0, 200);
}

function ThreadLink({ task }: { readonly task: ForgeTask }) {
  const gt = useGT();
  const path = task.developer?.threadPath;
  if (!path) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      render={<a href={path} target="_blank" rel="noopener noreferrer" />}
    >
      <ExternalLinkIcon />
      {gt`Open thread`}
    </Button>
  );
}

export function MeetingConsole({
  state,
  agent,
  inCall,
  onSelect,
  threadsOnly,
}: {
  readonly state: ForgeMeetingState;
  readonly agent: MeetingMedia["agent"];
  readonly inCall: boolean;
  readonly onSelect: (id: string) => void;
  readonly threadsOnly: boolean;
}) {
  const gt = useGT();
  const activity = useActivityLabels();
  const client = state.participants.find((person) => person.role === "client")?.name ?? "";
  const labels = {
    ...activity,
    started: gt`Started a thread`,
    joined: gt`Joined the call and started listening`,
    left: gt`Stopped listening`,
    heard: gt`Heard ${{ name: client }}`,
    said: gt`Said`,
    error: gt`Couldn't join the call. Trying again.`,
  };
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const entries = consoleEntries(state);
  const threads = state.tasks.filter((task) => task.developer?.model ?? task.observer?.model);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-xs">
      {(threadsOnly || threads.length > 0) && (
        <section
          aria-label={gt`Threads`}
          className={cn("min-h-0 overflow-y-auto", !threadsOnly && "max-h-2/5 shrink-0 border-b")}
        >
          <h2 className="px-4 pt-3 pb-1 text-sm font-semibold">{gt`Threads`}</h2>
          {threads.length === 0 && (
            <p className="p-4 text-sm text-muted-foreground">{gt`No threads yet`}</p>
          )}
          <ul className="divide-y">
            {threads.map((task) => {
              const owner = state.participants.find((person) => person.identity === task.owner);
              return (
                <li key={task.id} className="flex items-center gap-3 px-4 py-2.5">
                  <button
                    type="button"
                    className="min-w-0 flex-1 cursor-pointer text-start"
                    onClick={() => onSelect(task.id)}
                  >
                    <span className="block truncate text-sm font-medium">{task.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {[owner?.name, task.developer?.model ?? task.observer?.model]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </button>
                  <TaskBadge task={task} developer />
                  <ThreadLink task={task} />
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {!threadsOnly && (
        <>
          <h2 className="flex min-h-11 shrink-0 items-center gap-2 border-b px-4 text-sm font-semibold">
            <AudioLinesIcon className="size-4" />
            {gt`Forge AI log`}
          </h2>
          {entries.length === 0 ? (
            <p className="m-auto max-w-sm p-6 text-center text-sm leading-relaxed text-muted-foreground">
              {state.assistantEnabled === false
                ? gt`Forge AI is off`
                : inCall && agent === "absent"
                  ? gt`Forge AI isn't in the call yet. It joins by itself within a few seconds.`
                  : gt`What Forge AI hears, says and creates appears here during the call.`}
            </p>
          ) : (
            <ol className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto px-4 py-2">
              {entries.map(({ key, at, kind, actor, text, task }) => {
                const Icon = icons[kind];
                return (
                  <li key={key} className="flex gap-3 py-2 text-sm">
                    <Icon
                      className={cn(
                        "mt-0.5 size-4 shrink-0",
                        kind === "error"
                          ? "text-destructive-foreground"
                          : kind === "requested" || kind === "started"
                            ? "text-success-foreground"
                            : "text-muted-foreground",
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-xs text-muted-foreground">
                          {actor && actor !== "Forge" ? `${actor} · ${labels[kind]}` : labels[kind]}
                        </span>
                        <time className="shrink-0 text-xs text-muted-foreground tabular-nums">
                          {time.format(at)}
                        </time>
                      </div>
                      {task && (
                        <button
                          type="button"
                          className="max-w-full cursor-pointer truncate text-start font-medium hover:underline"
                          onClick={() => onSelect(task.id)}
                        >
                          {task.title}
                        </button>
                      )}
                      {text && (
                        <p
                          className={cn(
                            "leading-relaxed wrap-anywhere whitespace-pre-wrap",
                            task && "text-muted-foreground",
                            (kind === "command" || kind === "file") && "font-mono text-xs",
                          )}
                        >
                          {text}
                        </p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </>
      )}
    </div>
  );
}
