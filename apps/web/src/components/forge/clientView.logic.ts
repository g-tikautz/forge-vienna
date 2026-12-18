import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

export interface ClientViewSearch {
  readonly project?: string | undefined;
  readonly thread?: string | undefined;
  readonly preview?: string | undefined;
  /** Origin that serves task worktrees, e.g. the demo's `serve_nostore.py` over `~/.forge/worktrees`. */
  readonly tasks?: string | undefined;
  readonly livekit?: string | undefined;
  readonly meeting?: string | undefined;
}

export interface MeetingRequest {
  readonly task: string;
  readonly summary: ReadonlyArray<string>;
  readonly source: "voice" | "typed";
}

const MEETING_MARKER = /<!--\s*forge:meeting\s+source=(voice|typed)\s*-->/;

/** Reads the request worker messages carry: a task line, a summary section, then the marker. */
export function parseMeetingRequest(text: string): MeetingRequest | null {
  const marker = MEETING_MARKER.exec(text);
  if (!marker) return null;
  const lines = text.slice(0, marker.index).split("\n");
  let section: "intro" | "summary" | "other" = "intro";
  let task = "";
  const summary: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith("## ")) {
      section = line.slice(3).trim().toLowerCase() === "meeting summary" ? "summary" : "other";
    } else if (section === "intro" && task === "" && line !== "") {
      task = line;
    } else if (section === "summary" && /^[-*]\s+/.test(line)) {
      summary.push(line.replace(/^[-*]\s+/, ""));
    }
  }
  return { task, summary, source: marker[1] === "voice" ? "voice" : "typed" };
}

export type ClientTaskStatus = "queued" | "working" | "review" | "approved" | "attention";

export const CLIENT_TASK_STEPS = ["queued", "working", "review", "approved"] as const;

/** Approval is the developer settling (Mark as done) or archiving the thread in the T3 UI. */
export function clientTaskStatus(shell: EnvironmentThreadShell): ClientTaskStatus {
  if (shell.settledOverride === "settled" || shell.archivedAt !== null) return "approved";
  const status = shell.source.status;
  if (status === "preparing" || status === "queued") return "queued";
  if (status === "starting" || status === "running" || status === "waiting") return "working";
  const latest = shell.latestRun?.status;
  if (latest === undefined) return "queued";
  if (latest === "completed") return "review";
  if (latest === "preparing" || latest === "queued") return "queued";
  if (latest === "starting" || latest === "running" || latest === "waiting") return "working";
  return "attention";
}

export function previewFrameUrl(base: string, reloadCount: number): string {
  try {
    const url = new URL(base);
    url.searchParams.set("forge-reload", String(reloadCount));
    return url.toString();
  } catch {
    return base;
  }
}

const WORKTREES_SEGMENT = "/worktrees/";

/** Task worktrees live at `<home>/worktrees/<project>/<name>`; the tasks server serves `<home>/worktrees`. */
export function taskPreviewUrl(
  worktreePath: string | null,
  tasksBase: string | undefined,
): string | null {
  if (worktreePath === null || tasksBase === undefined) return null;
  const index = worktreePath.lastIndexOf(WORKTREES_SEGMENT);
  if (index === -1) return null;
  const relative = worktreePath
    .slice(index + WORKTREES_SEGMENT.length)
    .split("/")
    .filter((part) => part !== "")
    .map(encodeURIComponent)
    .join("/");
  return `${tasksBase.replace(/\/+$/, "")}/${relative}/`;
}
