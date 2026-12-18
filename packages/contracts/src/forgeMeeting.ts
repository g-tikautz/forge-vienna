import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const FORGE_MEETING_API = "/api/forge";

const text = (length: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(length));
const title = text(160);
const notes = Schema.Array(text(500)).check(Schema.isMaxLength(8));
const taskId = text(64);
const draftId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));

const AssistantLogKind = Schema.Literals(["joined", "heard", "said", "left", "error"]);
export const ForgeAssistantLog = Schema.Struct({
  at: Schema.Number,
  kind: AssistantLogKind,
  text: Schema.String,
});
export type ForgeAssistantLog = typeof ForgeAssistantLog.Type;

export const ForgeAgentMessage = Schema.Union([
  Schema.Struct({ type: Schema.Literal("settings"), room: text(128) }),
  Schema.Struct({
    type: Schema.Literal("request"),
    room: text(128),
    title,
    notes,
    task: text(4000),
  }),
  Schema.Struct({ type: Schema.Literal("summary"), room: text(128), summary: text(4000) }),
  Schema.Struct({
    type: Schema.Literal("log"),
    room: text(128),
    kind: AssistantLogKind,
    text: Schema.String.check(Schema.isMaxLength(1000)),
  }),
]);
export type ForgeAgentMessage = typeof ForgeAgentMessage.Type;

export const ForgeAction = Schema.Union([
  Schema.Struct({ type: Schema.Literal("assistant"), enabled: Schema.Boolean }),
  Schema.Struct({ type: Schema.Literal("request"), title, detail: Schema.optionalKey(text(4000)) }),
  Schema.Struct({ type: Schema.Literal("assign"), taskId, owner: Schema.NullOr(text(64)) }),
  Schema.Struct({ type: Schema.Literal("share"), taskId, draftId }),
  Schema.Struct({
    type: Schema.Literal("approve"),
    taskId,
    reviewId: text(64),
  }),
  Schema.Struct({
    type: Schema.Literals(["start", "reopen", "dismiss", "restore"]),
    taskId,
  }),
]);
export type ForgeAction = typeof ForgeAction.Type;

export const ForgeStateRequest = Schema.Struct({
  inCall: Schema.Boolean,
  taskId: Schema.optionalKey(taskId),
});
export type ForgeStateRequest = typeof ForgeStateRequest.Type;
export const ForgePreviewRequest = Schema.Struct({ taskId: Schema.optionalKey(taskId) });
export type ForgePreviewRequest = typeof ForgePreviewRequest.Type;

export const ForgeParticipant = Schema.Struct({
  identity: Schema.String,
  name: Schema.String,
  role: Schema.Literals(["developer", "client"]),
  online: Schema.Boolean,
  inCall: Schema.Boolean,
});
export type ForgeParticipant = typeof ForgeParticipant.Type;

export const ForgeActivity = Schema.Struct({
  at: Schema.Number,
  kind: Schema.Literals([
    "requested",
    "assigned",
    "started",
    "startFailed",
    "command",
    "file",
    "message",
    "shared",
    "approved",
    "published",
    "reopened",
    "dismissed",
    "restored",
  ]),
  actor: Schema.String,
  detail: Schema.String,
});
export type ForgeActivity = typeof ForgeActivity.Type;

export const ForgeTask = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  notes,
  source: Schema.Literals(["voice", "typed"]),
  owner: Schema.NullOr(Schema.String),
  status: Schema.Literals([
    "requested",
    "working",
    "attention",
    "review",
    "shared",
    "approved",
    "dismissed",
  ]),
  updatedAt: Schema.Number,
  reviewId: Schema.optionalKey(Schema.String),
  observer: Schema.optionalKey(
    Schema.Struct({ model: Schema.NullOr(Schema.String), activity: Schema.Array(ForgeActivity) }),
  ),
  developer: Schema.optionalKey(
    Schema.Struct({
      instructions: Schema.String,
      threadPath: Schema.NullOr(Schema.String),
      model: Schema.NullOr(Schema.String),
      activity: Schema.Array(ForgeActivity),
      canRetry: Schema.Boolean,
      needsResponse: Schema.Boolean,
    }),
  ),
});
export type ForgeTask = typeof ForgeTask.Type;

export const ForgeMeetingState = Schema.Struct({
  title: Schema.String,
  self: Schema.String,
  claudeSignIn: Schema.optionalKey(Schema.Boolean),
  participants: Schema.Array(ForgeParticipant),
  tasks: Schema.Array(ForgeTask),
  summary: Schema.String,
  model: Schema.optionalKey(Schema.String),
  assistantLog: Schema.optionalKey(Schema.Array(ForgeAssistantLog)),
  assistantEnabled: Schema.optionalKey(Schema.Boolean),
  demoMode: Schema.optionalKey(Schema.Boolean),
  liveRevision: Schema.optionalKey(Schema.String),
  workspace: Schema.optionalKey(Schema.Boolean),
});
export type ForgeMeetingState = typeof ForgeMeetingState.Type;

export const ForgeLogin = Schema.Struct({ token: Schema.String });
export const ForgeWorkspace = Schema.Struct({ url: Schema.String });
export const ForgeJoin = Schema.Struct({ url: Schema.String, token: Schema.String });
export const ForgePreview = Schema.Struct({ html: Schema.String, css: Schema.String });
export type ForgePreview = typeof ForgePreview.Type;
export const ForgePreviewResponse = Schema.Struct({
  ...ForgePreview.fields,
  draftId: Schema.optionalKey(draftId),
});
export type ForgePreviewResponse = typeof ForgePreviewResponse.Type;
