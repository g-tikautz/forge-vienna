import {
  FORGE_MEETING_API,
  type ForgeAction,
  ForgeJoin,
  ForgeLogin,
  ForgeMeetingState,
  ForgePreviewResponse,
  type ForgeStateRequest,
  ForgeWorkspace,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { useGT } from "gt-react";

type Operation =
  | "login"
  | "logout"
  | "state"
  | "join"
  | "action"
  | "preview"
  | "claude"
  | "workspace";

export class MeetingHttpError extends Schema.TaggedError<MeetingHttpError>()("MeetingHttpError", {
  status: Schema.Number,
}) {}

export const isMeetingHttpError = Schema.is(MeetingHttpError);

export function meetingError(cause: unknown, gt: ReturnType<typeof useGT>): string {
  if (isMeetingHttpError(cause)) {
    switch (cause.status) {
      case 401:
        return gt`This invite or session is no longer valid. Open your latest invite.`;
      case 403:
        return gt`You don't have access to this action.`;
      case 404:
        return gt`This meeting is unavailable or has expired. Ask the host for a new invite.`;
      case 409:
        return gt`Someone changed this task. Check its status and try again.`;
      case 422:
        return gt`Couldn't start the task. Check your provider connection and project.`;
      case 429:
        return gt`This meeting has reached its request limit.`;
      case 400:
        return gt`Check your input and try again.`;
    }
  }
  return gt`Can't reach the meeting. Check your connection and try again.`;
}

export async function meetingPost(
  operation: Operation,
  token: string,
  body: object = {},
  signal?: AbortSignal,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(operation === "state" ? 10_000 : 60_000);
  const response = await fetch(`${FORGE_MEETING_API}/${operation}`, {
    method: "POST",
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new MeetingHttpError({ status: response.status });
  return response.status === 204 ? undefined : response.json();
}

const decodeLogin = Schema.decodeUnknownSync(ForgeLogin);
const decodeJoin = Schema.decodeUnknownSync(ForgeJoin);
const decodeWorkspace = Schema.decodeUnknownSync(ForgeWorkspace);
const decodeState = Schema.decodeUnknownSync(ForgeMeetingState);
const decodePreview = Schema.decodeUnknownSync(ForgePreviewResponse);

export const meetingApi = {
  async login(invite: string) {
    const code = invite.trim().split("#").at(-1) ?? "";
    if (!/^[\w-]{43}$/.test(code)) throw new MeetingHttpError({ status: 401 });
    return decodeLogin(await meetingPost("login", code)).token;
  },
  logout: (token: string) => meetingPost("logout", token),
  async join(token: string) {
    return decodeJoin(await meetingPost("join", token));
  },
  async state(token: string, input: ForgeStateRequest, signal: AbortSignal) {
    return decodeState(await meetingPost("state", token, input, signal));
  },
  async workspace(token: string) {
    return decodeWorkspace(await meetingPost("workspace", token)).url;
  },
  action: (token: string, input: ForgeAction) => meetingPost("action", token, input),
  async preview(token: string, taskId: string | null, signal: AbortSignal) {
    return decodePreview(await meetingPost("preview", token, taskId ? { taskId } : {}, signal));
  },
};
