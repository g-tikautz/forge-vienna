import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ForgeClaudeAction = Schema.Union([
  Schema.Struct({ type: Schema.Literals(["status", "start", "cancel"]) }),
  Schema.Struct({
    type: Schema.Literal("complete"),
    code: TrimmedNonEmptyString.check(Schema.isMaxLength(4096), Schema.isPattern(/^\S+$/)),
  }),
]);
export type ForgeClaudeAction = typeof ForgeClaudeAction.Type;

/** `url` is the claude.ai page that shows the code to paste; it is set only with status `code`. */
export const ForgeClaudeState = Schema.Struct({
  status: Schema.Literals(["signedOut", "starting", "code", "verifying", "signedIn", "failed"]),
  url: Schema.optionalKey(Schema.String),
});
export type ForgeClaudeState = typeof ForgeClaudeState.Type;
