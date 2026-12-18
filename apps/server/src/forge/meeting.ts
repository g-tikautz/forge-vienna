import {
  ForgeActivity,
  ForgeAssistantLog,
  type ForgeAgentMessage,
  ForgePreview,
  ForgeTask,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { base64UrlEncode } from "../auth/utils.ts";
import * as PayloadSigner from "../auth/PayloadSigner.ts";

export class MeetingError extends Schema.TaggedError<MeetingError>()("MeetingError", {
  reason: Schema.Literals([
    "inactive",
    "unauthorized",
    "denied",
    "invalid",
    "conflict",
    "full",
    "unavailable",
    "launch",
    "preview",
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Meeting operation failed (${this.reason}).`;
  }
}

const CodeHash = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const Identity = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
export const MeetingConfig = Schema.Struct({
  room: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  title: TrimmedNonEmptyString,
  projectId: ProjectId,
  baseBranch: TrimmedNonEmptyString,
  expiresAt: Schema.Int,
  demoMode: Schema.optionalKey(Schema.Boolean),
  // A private origin, such as a tailnet address, where remote developers reach the full workspace.
  workspaceUrl: Schema.optional(
    Schema.String.check(Schema.isPattern(/^https:\/\/[a-z0-9.-]+(:\d+)?$/)),
  ),
  livekit: Schema.Struct({
    url: TrimmedNonEmptyString,
    apiKey: TrimmedNonEmptyString,
    apiSecret: TrimmedNonEmptyString,
    agentName: Schema.optional(Schema.String),
  }),
  members: Schema.Array(
    Schema.Struct({
      identity: Identity,
      name: TrimmedNonEmptyString,
      role: Schema.Literals(["developer", "client"]),
      codeHash: CodeHash,
      providerId: Schema.optional(ProviderInstanceId),
      model: Schema.optional(TrimmedNonEmptyString),
    }),
  ),
  agentHash: CodeHash,
});
export type MeetingConfig = typeof MeetingConfig.Type;
export type Member = MeetingConfig["members"][number];

export function demoOwner(config: MeetingConfig) {
  return config.members.find(
    (member) =>
      member.identity === "gregor" &&
      member.role === "developer" &&
      member.providerId !== undefined &&
      member.model?.startsWith("grok-"),
  );
}

const Request = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  instructions: Schema.String,
  notes: ForgeTask.fields.notes,
  source: ForgeTask.fields.source,
  owner: Schema.NullOr(Identity),
  threadId: Schema.NullOr(ThreadId),
  activity: Schema.Array(ForgeActivity),
  dismissed: Schema.Boolean,
  approved: Schema.Boolean,
  shared: Schema.NullOr(Schema.Struct({ id: Schema.String, snapshot: ForgePreview })),
  autoRun: Schema.optionalKey(Schema.Boolean),
});
export type Request = typeof Request.Type;
export const Board = Schema.Struct({
  summary: Schema.String,
  tasks: Schema.Array(Request),
  assistantLog: Schema.optionalKey(Schema.Array(ForgeAssistantLog)),
  assistantEnabled: Schema.optionalKey(Schema.Boolean),
  liveTaskId: Schema.optionalKey(Schema.String),
});
export type Board = typeof Board.Type;

const encodeClaims = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
export const roomCredentials = Effect.fn("ForgeMeeting.roomCredentials")(function* (
  config: MeetingConfig,
  member: Member,
  now: number,
  assistantEnabled: boolean,
) {
  const { url, apiKey, apiSecret, agentName } = config.livekit;
  const signer = yield* PayloadSigner.fromSecret(new TextEncoder().encode(apiSecret));
  const header = base64UrlEncode('{"alg":"HS256","typ":"JWT"}');
  const payload = base64UrlEncode(
    yield* encodeClaims({
      iss: apiKey,
      sub: member.identity,
      name: member.name,
      nbf: Math.floor(now / 1000) - 5,
      exp: Math.floor(Math.min(now + 600_000, config.expiresAt) / 1000),
      video: {
        room: config.room,
        roomJoin: true,
        canPublish: true,
        canPublishData: false,
        canSubscribe: true,
        canPublishSources: ["microphone", "screen_share", "screen_share_audio"],
      },
      ...(agentName && assistantEnabled ? { roomConfig: { agents: [{ agentName }] } } : {}),
    }).pipe(Effect.orDie),
  );
  const body = `${header}.${payload}`;
  return { url, token: `${body}.${yield* signer.sign(body)}` };
});

export function newRequest(
  id: string,
  at: number,
  actor: string,
  input: Extract<ForgeAgentMessage, { type: "request" }> | { title: string; detail?: string },
): Request {
  const voice = "task" in input;
  return {
    id,
    title: input.title,
    source: voice ? "voice" : "typed",
    notes: voice ? input.notes : input.detail ? [input.detail.slice(0, 500)] : [],
    instructions: voice ? input.task : (input.detail ?? input.title),
    owner: null,
    threadId: null,
    shared: null,
    approved: false,
    dismissed: false,
    activity: [{ at, actor, kind: "requested", detail: "" }],
  };
}

export function threadMessage(task: Request) {
  const notes = task.notes.map((note) => "- " + note).join("\n");
  return `${task.title}\n\n## Meeting summary\n\n${notes}\n\n## Task\n\n${task.instructions}\n\n<!-- forge:meeting source=${task.source} -->`;
}

export function requestStatus(
  task: Request,
  shell: OrchestrationV2ThreadShell | null,
): ForgeTask["status"] {
  if (task.dismissed) return "dismissed";
  if (task.approved) return "approved";
  if (task.shared) return "shared";
  if (!task.threadId) return "requested";
  if (!shell || shell.deletedAt || shell.pendingRuntimeRequest) return "attention";
  if (shell.status === "completed") return "review";
  if (shell.archivedAt) return "attention";
  if (
    shell.status === "running" ||
    shell.status === "starting" ||
    shell.status === "preparing" ||
    shell.status === "queued" ||
    shell.status === "waiting"
  )
    return "working";
  return "attention";
}

export function canRetry(shell: OrchestrationV2ThreadShell | null) {
  return (
    !shell ||
    shell.deletedAt !== null ||
    shell.archivedAt !== null ||
    shell.status === "failed" ||
    shell.status === "interrupted" ||
    shell.status === "cancelled" ||
    shell.status === "rolled_back"
  );
}

export function activityFor(item: OrchestrationV2TurnItem): ForgeActivity[] {
  const common = { at: DateTime.toEpochMillis(item.updatedAt), actor: "Forge" };
  switch (item.type) {
    case "command_execution":
      return [
        { ...common, kind: "command", detail: (item.description || item.input).slice(0, 180) },
      ];
    case "file_change":
      return [{ ...common, kind: "file", detail: item.fileName.slice(-150) }];
    case "assistant_message":
      return item.text.trim()
        ? [{ ...common, kind: "message", detail: item.text.trim().slice(0, 240) }]
        : [];
    default:
      return [];
  }
}
