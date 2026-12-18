import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CheckIcon, ExternalLinkIcon, RotateCwIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useProjects, useQuietThreadProjection, useQuietThreadShells } from "~/state/entities";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  CLIENT_TASK_STEPS,
  type ClientTaskStatus,
  type ClientViewSearch,
  clientTaskStatus,
  parseMeetingRequest,
  previewFrameUrl,
  taskPreviewUrl,
} from "./clientView.logic";
import { ForgeWordmark } from "./ForgeMark";
import { MeetingPanel } from "./MeetingPanel";
import { MeetingSummary } from "./MeetingSummary";

const DEFAULT_PREVIEW_URL = "http://127.0.0.1:4321";

function newestFirst(a: EnvironmentThreadShell, b: EnvironmentThreadShell) {
  return b.createdAt.localeCompare(a.createdAt);
}

export function ClientView({ search }: { readonly search: ClientViewSearch }) {
  const gt = useGT();
  const projects = useProjects();
  const shells = useQuietThreadShells();
  const rootThreads = shells
    .filter((shell) => shell.lineage.parentThreadId === null && shell.deletedAt === null)
    .toSorted(newestFirst);
  const latest = rootThreads[0];
  const project =
    projects.find((candidate) => candidate.id === search.project) ??
    (latest
      ? projects.find(
          (candidate) =>
            candidate.id === latest.projectId && candidate.environmentId === latest.environmentId,
        )
      : undefined) ??
    projects[0] ??
    null;
  const threads = project
    ? rootThreads.filter(
        (shell) => shell.projectId === project.id && shell.environmentId === project.environmentId,
      )
    : [];
  const selected = threads.find((shell) => shell.id === search.thread) ?? threads[0] ?? null;
  const status = selected ? clientTaskStatus(selected) : null;

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-background text-foreground">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b px-5">
        <ForgeWordmark className="text-base" />
        <span className="text-sm text-muted-foreground">{gt`Client view`}</span>
        {project ? (
          <span className="min-w-0 truncate text-sm font-medium">{project.title}</span>
        ) : null}
        <Button
          className="ml-auto"
          variant="outline"
          size="sm"
          render={
            selected ? (
              <Link
                target={search.meeting ? "_blank" : "_self"}
                rel="noopener"
                to="/$environmentId/$threadId"
                params={{ environmentId: selected.environmentId, threadId: selected.id }}
              />
            ) : (
              <Link to="/" target={search.meeting ? "_blank" : "_self"} rel="noopener" />
            )
          }
        >
          {gt`Developer view`}
        </Button>
      </header>
      <main className="grid min-h-0 flex-1 grid-rows-[auto_minmax(420px,1fr)] gap-4 overflow-y-auto p-4 lg:grid-cols-[minmax(320px,420px)_1fr] lg:grid-rows-1 lg:overflow-hidden">
        <section className="flex min-h-0 flex-col gap-4 lg:overflow-y-auto">
          {search.livekit && search.meeting ? (
            <MeetingPanel url={search.livekit} token={search.meeting} />
          ) : null}
          {selected && status ? (
            <RequestCard shell={selected} status={status} />
          ) : (
            <div className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
              {gt`No requests yet. They show up here as soon as the developer's agent picks one up.`}
            </div>
          )}
          {threads.length > 1 ? (
            <RequestList threads={threads} selectedId={selected?.id ?? null} />
          ) : null}
          <MeetingSummary threads={threads} />
        </section>
        <PreviewPanel
          url={search.preview ?? DEFAULT_PREVIEW_URL}
          taskUrl={selected ? taskPreviewUrl(selected.worktreePath, search.tasks) : null}
          watchKey={
            selected && status
              ? `${threadKey({ environmentId: selected.environmentId, threadId: selected.id })}:${status}`
              : null
          }
        />
      </main>
    </div>
  );
}

function useStatusLabel() {
  const gt = useGT();
  return (status: ClientTaskStatus) => {
    switch (status) {
      case "queued":
        return gt`Queued`;
      case "working":
        return gt`Working`;
      case "review":
        return gt`Ready for review`;
      case "approved":
        return gt`Approved`;
      case "attention":
        return gt`Needs attention`;
    }
  };
}

const STATUS_BADGE = {
  queued: "secondary",
  working: "info",
  review: "warning",
  approved: "success",
  attention: "error",
} as const;

function RequestCard({
  shell,
  status,
}: {
  readonly shell: EnvironmentThreadShell;
  readonly status: ClientTaskStatus;
}) {
  const gt = useGT();
  const statusLabel = useStatusLabel();
  const thread = useQuietThreadProjection({
    environmentId: shell.environmentId,
    threadId: shell.id,
  });
  const userMessages =
    thread?.projection.messages.filter((message) => message.role === "user") ?? [];
  const request =
    userMessages
      .map((message) => parseMeetingRequest(message.text))
      .find((parsed) => parsed !== null) ?? null;
  const fallbackText = userMessages[0]?.text.trim() ?? "";
  const reachedIndex = CLIENT_TASK_STEPS.indexOf(status === "attention" ? "working" : status);

  return (
    <article className="flex flex-col gap-5 rounded-xl border bg-card p-5 text-card-foreground">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {gt`Your request`}
          </p>
          <h1 className="mt-1 text-lg leading-snug font-semibold">
            {request?.task || shell.title}
          </h1>
        </div>
        <Badge variant={STATUS_BADGE[status]} size="lg" className="shrink-0">
          {statusLabel(status)}
        </Badge>
      </div>

      <ol className="grid grid-cols-4 gap-2">
        {CLIENT_TASK_STEPS.map((step, index) => {
          const done = index < reachedIndex || (step === "approved" && status === "approved");
          const current = index === reachedIndex && !done;
          return (
            <li key={step} className="flex flex-col gap-1.5">
              <span
                className={cn(
                  "h-1.5 rounded-full",
                  done ? "bg-primary" : current ? "bg-primary/50" : "bg-muted",
                )}
              />
              <span
                className={cn(
                  "flex items-center gap-1 text-xs",
                  done || current ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {done ? <CheckIcon className="size-3" /> : null}
                {statusLabel(step)}
              </span>
            </li>
          );
        })}
      </ol>

      {request ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold">{gt`Meeting summary`}</h2>
            {request.source === "typed" ? (
              <Badge variant="outline" size="sm">
                {gt({ context: "request entered by keyboard, not voice" })`typed`}
              </Badge>
            ) : null}
          </div>
          {request.summary.length > 0 ? (
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
              {request.summary.map((bullet) => (
                <li key={bullet}>{bullet}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : fallbackText ? (
        <p className="line-clamp-6 text-sm whitespace-pre-wrap text-muted-foreground">
          {fallbackText}
        </p>
      ) : null}
    </article>
  );
}

function RequestList({
  threads,
  selectedId,
}: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly selectedId: string | null;
}) {
  const gt = useGT();
  const statusLabel = useStatusLabel();
  return (
    <nav className="flex flex-col gap-1 rounded-xl border p-2">
      <p className="px-2 py-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {gt`All requests`}
      </p>
      {threads.map((shell) => {
        const status = clientTaskStatus(shell);
        return (
          <Link
            key={threadKey({ environmentId: shell.environmentId, threadId: shell.id })}
            to="/client"
            search={(previous) => ({ ...previous, thread: shell.id })}
            className={cn(
              "flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-accent",
              shell.id === selectedId && "bg-accent",
            )}
          >
            <span className="min-w-0 truncate">{shell.title}</span>
            <Badge variant={STATUS_BADGE[status]} className="shrink-0">
              {statusLabel(status)}
            </Badge>
          </Link>
        );
      })}
    </nav>
  );
}

function PreviewPanel({
  url: liveUrl,
  taskUrl,
  watchKey,
}: {
  readonly url: string;
  /** The selected task's own worktree, before it is merged into the live site. */
  readonly taskUrl: string | null;
  readonly watchKey: string | null;
}) {
  const gt = useGT();
  const [showLive, setShowLive] = useState(false);
  const url = taskUrl !== null && !showLive ? taskUrl : liveUrl;
  const [reloadCount, setReloadCount] = useState(0);
  const [seenWatchKey, setSeenWatchKey] = useState(watchKey);
  if (seenWatchKey !== watchKey) {
    setSeenWatchKey(watchKey);
    setReloadCount((count) => count + 1);
  }

  return (
    <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <span className="text-sm font-medium">{gt`Live preview`}</span>
        {taskUrl !== null ? (
          <div className="flex items-center gap-0.5 rounded-lg border p-0.5">
            <Button
              variant={showLive ? "ghost" : "secondary"}
              size="xs"
              onClick={() => setShowLive(false)}
            >
              {gt`This change`}
            </Button>
            <Button
              variant={showLive ? "secondary" : "ghost"}
              size="xs"
              onClick={() => setShowLive(true)}
            >
              {gt`Live site`}
            </Button>
          </div>
        ) : null}
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{url}</span>
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Reload preview`}
            onClick={() => setReloadCount((count) => count + 1)}
          >
            <RotateCwIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Open preview in a new tab`}
            render={<a href={url} target="_blank" rel="noreferrer" />}
          >
            <ExternalLinkIcon />
          </Button>
        </div>
      </div>
      <iframe
        key={reloadCount}
        sandbox="allow-scripts allow-forms allow-popups"
        title={gt`Live preview`}
        src={previewFrameUrl(url, reloadCount)}
        className="min-h-0 flex-1 bg-white"
      />
    </section>
  );
}
