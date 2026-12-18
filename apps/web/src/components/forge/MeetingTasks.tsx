import type { ForgeAction, ForgeActivity, ForgeMeetingState, ForgeTask } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  AudioLinesIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  ClipboardListIcon,
  ExternalLinkIcon,
  FilePenLineIcon,
  HistoryIcon,
  ListChecksIcon,
  MonitorIcon,
  PlayIcon,
  PlusIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Avatar } from "./MeetingPanel";

export interface TaskActions {
  readonly state: ForgeMeetingState;
  readonly busy: boolean;
  readonly selected: ForgeTask | null;
  readonly onSelect: (id: string | null) => void;
  readonly onAction: (action: ForgeAction) => Promise<boolean>;
}

interface PanelProps extends TaskActions {
  readonly developer: boolean;
  readonly readOnly: boolean;
  readonly canStart: boolean;
  readonly onPreview: (task: ForgeTask) => void;
  readonly onClose: () => void;
}

const badgeStyle = {
  requested: "secondary",
  working: "info",
  attention: "error",
  review: "warning",
  shared: "info",
  approved: "success",
  dismissed: "secondary",
} as const;

export function TaskBadge({
  task,
  developer,
}: {
  readonly task: ForgeTask;
  readonly developer: boolean;
}) {
  const gt = useGT();
  const labels = {
    requested: gt`Requested`,
    working: gt`In progress`,
    attention: developer ? gt`Needs attention` : gt`With the team`,
    review: developer ? gt`Review changes` : gt`Team reviewing`,
    shared: developer ? gt`With client` : gt`Ready for review`,
    approved: gt`Approved`,
    dismissed: gt`Set aside`,
  };
  return (
    <Badge
      variant={task.status === "attention" && !developer ? "secondary" : badgeStyle[task.status]}
    >
      {labels[task.status]}
    </Badge>
  );
}

export function useActivityLabels() {
  const gt = useGT();
  return {
    requested: gt`Added a request`,
    assigned: gt`Changed owner`,
    started: gt`Started work`,
    startFailed: gt`Couldn't start automatically`,
    shared: gt`Shared a preview`,
    approved: gt`Approved the preview`,
    published: gt`Updated the live demo page`,
    reopened: gt`Withdrew the preview`,
    dismissed: gt`Set aside`,
    restored: gt`Restored`,
    command: gt`Command`,
    file: gt`File changed`,
    message: gt`Agent update`,
  };
}

function ActivityLog({ events }: { readonly events: ReadonlyArray<ForgeActivity> }) {
  const gt = useGT();
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
  const labels = useActivityLabels();
  return (
    <section className="space-y-4 border-t pt-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <HistoryIcon className="size-4" />
        {gt`Activity`}
      </h3>
      <ol className="space-y-4">
        {events.map(({ at, actor, kind, detail }) => {
          const Icon =
            kind === "command"
              ? TerminalIcon
              : kind === "file"
                ? FilePenLineIcon
                : kind === "approved"
                  ? CheckCircle2Icon
                  : HistoryIcon;
          return (
            <li
              className="flex items-start gap-2.5 text-xs"
              key={`${at}-${actor}-${kind}-${detail}`}
            >
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <span className="wrap-anywhere">
                    <strong className="font-semibold">{actor}</strong> · {labels[kind]}
                  </span>
                  <time className="shrink-0 text-muted-foreground tabular-nums">
                    {time.format(at)}
                  </time>
                </div>
                {detail && (
                  <p
                    className={cn(
                      "mt-1 leading-relaxed wrap-anywhere whitespace-pre-wrap text-muted-foreground",
                      (kind === "command" || kind === "file") && "font-mono",
                    )}
                  >
                    {detail}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function AddRequest({
  onAction,
  busy,
  onClose,
  developer,
}: Pick<PanelProps, "onAction" | "busy" | "onClose" | "developer">) {
  const gt = useGT();
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  return (
    <form
      className="flex flex-col gap-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!title.trim() || busy) return;
        const detail = details.trim();
        void onAction({ type: "request", title: title.trim(), ...(detail ? { detail } : {}) }).then(
          (added) => {
            if (added) onClose();
          },
        );
      }}
    >
      <label className="grid gap-2 text-sm font-medium">
        {gt`What should change?`}
        <Input
          autoFocus
          value={title}
          onChange={(event) => setTitle(event.currentTarget.value)}
          required
          maxLength={160}
          placeholder={gt`Add opening hours`}
        />
      </label>
      <label className="grid gap-2 text-sm font-medium">
        {gt`Details (optional)`}
        <Textarea
          rows={4}
          maxLength={4000}
          value={details}
          onChange={(event) => setDetails(event.currentTarget.value)}
        />
      </label>
      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onClose}>{gt`Cancel`}</Button>
        <Button type="submit" disabled={!title.trim() || busy}>
          {developer ? gt`Add task` : gt`Send request`}
          <ArrowRightIcon />
        </Button>
      </div>
    </form>
  );
}

function TaskDetails({ panel, task }: { readonly panel: PanelProps; readonly task: ForgeTask }) {
  const gt = useGT();
  const { state, developer, canStart, onAction, onPreview, busy } = panel;
  const { status, id: taskId } = task;
  const owner = state.participants.find((person) => person.identity === task.owner);
  const own = !owner || task.owner === state.self;
  const details = task.developer;
  const activity = details ?? task.observer;
  const canAssign =
    developer &&
    !state.demoMode &&
    (status === "requested" ||
      status === "attention" ||
      status === "working" ||
      status === "review");
  const start =
    (status === "requested" || details?.canRetry) && (!state.demoMode || state.self === "gregor");
  const isShared = status === "shared" || status === "approved";
  const canPreview = !state.demoMode && (isShared || (developer && status === "review"));
  return (
    <article className="space-y-5 overflow-y-auto p-5">
      <div className="space-y-2.5">
        <div className="flex items-center gap-2">
          <TaskBadge task={task} developer={developer} />
          {task.source === "voice" && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <AudioLinesIcon className="size-3.5" />
              {gt`From the call`}
            </span>
          )}
        </div>
        <h3 className="text-base leading-snug font-semibold wrap-anywhere">{task.title}</h3>
        {[...new Set(task.notes)].map((note) => (
          <p key={note} className="text-sm leading-relaxed wrap-anywhere text-muted-foreground">
            {note}
          </p>
        ))}
        {details &&
          details.instructions !== task.title &&
          !task.notes.includes(details.instructions) && (
            <div className="rounded-lg bg-muted/55 p-3 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
              <h4 className="mb-1 text-xs font-medium text-muted-foreground">{gt`Agent instructions`}</h4>
              {details.instructions}
            </div>
          )}
      </div>
      {canAssign ? (
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="text-muted-foreground">{gt`Owner`}</span>
          <Select<string>
            value={task.owner ?? ""}
            disabled={busy}
            onValueChange={(value) => {
              if (value !== null) void onAction({ type: "assign", taskId, owner: value || null });
            }}
          >
            <SelectTrigger aria-label={gt`Owner`} size="sm" className="max-w-48">
              <span className="truncate">{owner?.name ?? gt`Unassigned`}</span>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="">{gt`Unassigned`}</SelectItem>
              {state.participants
                .filter((person) => person.role === "developer")
                .map((person) => (
                  <SelectItem key={person.identity} value={person.identity}>
                    {person.name}
                  </SelectItem>
                ))}
            </SelectPopup>
          </Select>
        </div>
      ) : (
        owner && (
          <div className="flex items-center gap-2 text-sm">
            <Avatar name={owner.name} identity={owner.identity} />
            {owner.name}
          </div>
        )
      )}
      <div className="flex flex-wrap gap-2">
        {developer && start && own && (
          <Button
            disabled={busy || !canStart}
            onClick={() => void onAction({ type: "start", taskId })}
          >
            <PlayIcon />
            {status === "requested" ? gt`Start task` : gt`Retry task`}
          </Button>
        )}
        {developer && status === "requested" && (
          <Button
            disabled={busy}
            variant="ghost-muted"
            onClick={() => void onAction({ type: "dismiss", taskId })}
          >{gt`Set aside`}</Button>
        )}
        {developer && status === "dismissed" && (
          <Button
            disabled={busy}
            variant="outline"
            onClick={() => void onAction({ type: "restore", taskId })}
          >{gt`Restore`}</Button>
        )}
        {canPreview && (
          <Button onClick={() => onPreview(task)}>
            <MonitorIcon />
            {gt`View preview`}
          </Button>
        )}
        {developer && isShared && !state.demoMode && (
          <Button
            disabled={busy}
            variant="outline"
            onClick={() => void onAction({ type: "reopen", taskId })}
          >{gt`Withdraw preview`}</Button>
        )}
        {details?.threadPath && (
          <Button
            variant="outline"
            render={<a href={details.threadPath} target="_blank" rel="noopener noreferrer" />}
          >
            <ExternalLinkIcon />
            {gt`Open thread`}
          </Button>
        )}
        {details?.needsResponse && (
          <p className="w-full text-sm text-warning-foreground">
            {details.threadPath
              ? gt`Open the thread to respond to the agent.`
              : gt`The agent needs a response from the host in Forge.`}
          </p>
        )}
        {activity && (
          <p className="w-full text-xs leading-relaxed text-muted-foreground">
            {start && own && !canStart
              ? gt`Connect your provider before starting work.`
              : start && !own && owner
                ? gt`Waiting for ${{ name: owner.name }} to start.`
                : (activity.model ?? (start ? state.model : null))}
          </p>
        )}
      </div>
      {activity && <ActivityLog events={activity.activity} />}
    </article>
  );
}

export function MeetingTasks(panel: PanelProps) {
  const gt = useGT();
  const { state, selected, onSelect, onClose, developer, readOnly } = panel;
  const [adding, setAdding] = useState(false);
  const [mine, setMine] = useState(false);
  const [summary, showSummary] = useState(false);
  const tasks = state.tasks.filter(
    (task) => (!mine || task.owner === state.self) && (developer || task.status !== "dismissed"),
  );
  const heading = developer || readOnly ? gt`Meeting tasks` : gt`Requests`;
  const subview = adding || selected || summary;
  function back() {
    setAdding(false);
    showSummary(false);
    onSelect(null);
  }
  return (
    <aside
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-card"
      aria-label={heading}
    >
      <div className="flex min-h-14 shrink-0 items-center gap-2 border-b px-4">
        {subview ? (
          <Button variant="ghost" size="icon-sm" aria-label={gt`Back`} onClick={back}>
            <ArrowLeftIcon />
          </Button>
        ) : (
          <ListChecksIcon className="size-4" />
        )}
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {adding ? gt`New request` : summary ? gt`Meeting notes` : heading}
        </h2>
        {!subview && !readOnly && (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <PlusIcon />
            {developer ? gt`Add task` : gt`Request change`}
          </Button>
        )}
        <Button variant="ghost-muted" size="icon-sm" aria-label={gt`Close panel`} onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      {adding ? (
        <div className="overflow-y-auto">
          <AddRequest
            busy={panel.busy}
            developer={developer}
            onAction={panel.onAction}
            onClose={back}
          />
        </div>
      ) : summary ? (
        <p className="overflow-y-auto p-5 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
          {state.summary}
        </p>
      ) : selected ? (
        <TaskDetails panel={panel} task={selected} />
      ) : (
        <>
          {developer && (
            <div className="flex gap-1.5 px-4 pt-4">
              <Button
                size="sm-pill"
                aria-pressed={!mine}
                variant={!mine ? "secondary" : "ghost-muted"}
                onClick={() => setMine(false)}
              >{gt`All tasks`}</Button>
              <Button
                size="sm-pill"
                aria-pressed={mine}
                variant={mine ? "secondary" : "ghost-muted"}
                onClick={() => setMine(true)}
              >{gt`Assigned to me`}</Button>
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both p-3">
            {tasks.length === 0 && (
              <div className="mx-auto flex max-w-64 flex-col items-center gap-2 px-2 py-12 text-center">
                <div className="mb-2 rounded-2xl bg-muted p-3 text-muted-foreground">
                  <ClipboardListIcon className="size-6" />
                </div>
                <h3 className="text-sm font-semibold">
                  {mine ? gt`Nothing assigned to you` : gt`No requests yet`}
                </h3>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {mine
                    ? gt`Choose a task to take ownership.`
                    : state.demoMode || readOnly
                      ? gt`Requests from the call appear here.`
                      : developer
                        ? gt`Requests from the call appear here. Assign each one before work begins.`
                        : gt`Describe a change in the meeting or send a request here.`}
                </p>
              </div>
            )}
            <ul className="divide-y">
              {tasks.map((task) => {
                const owner = state.participants.find((person) => person.identity === task.owner);
                return (
                  <li key={task.id}>
                    <button
                      type="button"
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-3.5 text-start hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      onClick={() => onSelect(task.id)}
                    >
                      <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
                        <span className="text-sm leading-snug font-medium wrap-anywhere">
                          {task.title}
                        </span>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <TaskBadge task={task} developer={developer} />
                          {owner ? (
                            <span>{owner.name}</span>
                          ) : (
                            developer && <span>{gt`Unassigned`}</span>
                          )}
                          {task.source === "voice" && (
                            <AudioLinesIcon className="size-3.5" aria-label={gt`From the call`} />
                          )}
                        </div>
                      </div>
                      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          {state.summary && (
            <div className="border-t p-3">
              <Button className="w-full" variant="outline" onClick={() => showSummary(true)}>
                <FilePenLineIcon />
                {gt`Meeting notes`}
              </Button>
            </div>
          )}
        </>
      )}
    </aside>
  );
}
