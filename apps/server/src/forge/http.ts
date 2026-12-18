import {
  FORGE_MEETING_API,
  ForgeAction,
  ForgeAgentMessage,
  ForgeClaudeAction,
  ForgePreviewRequest,
  ForgeStateRequest,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import * as ForgeMeeting from "./ForgeMeeting.ts";
import { MeetingError } from "./meeting.ts";

const headers = { "cache-control": "no-store" };
const status = {
  inactive: 404,
  unauthorized: 401,
  denied: 403,
  invalid: 400,
  conflict: 409,
  full: 429,
  unavailable: 503,
  launch: 422,
  preview: 422,
} as const;

const endpoint = <A, I, T>(
  name: string,
  schema: Schema.Codec<A, I>,
  operation: (
    service: ForgeMeeting.ForgeMeeting["Service"],
    token: string,
    body: A,
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<T, MeetingError>,
) =>
  HttpRouter.add(
    "POST",
    `${FORGE_MEETING_API}/${name}`,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const token = /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(request.headers.authorization ?? "")?.[1];
      if (!token) return yield* new MeetingError({ reason: "unauthorized" });
      if (
        Number(request.headers["content-length"] ?? 0) > 32768 ||
        request.headers["content-type"]?.split(";")[0] !== "application/json"
      ) {
        return yield* new MeetingError({ reason: "invalid" });
      }
      const input = yield* request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(32768)),
        Effect.flatMap(Schema.decodeUnknownEffect(schema)),
        Effect.mapError((cause) => new MeetingError({ reason: "invalid", cause })),
      );
      const result = yield* operation(yield* ForgeMeeting.ForgeMeeting, token, input, request);
      return result === undefined
        ? HttpServerResponse.empty({ status: 204, headers })
        : yield* HttpServerResponse.json(result, { headers });
    }).pipe(
      Effect.catchTags({
        MeetingError: ({ reason }) =>
          HttpServerResponse.json({ reason }, { status: status[reason], headers }),
      }),
    ),
  );

const empty = Schema.Struct({});
export const layer = Layer.mergeAll(
  endpoint("login", empty, (service, token) => service.login(token)),
  endpoint("logout", empty, (service, token) => service.logout(token)),
  endpoint("join", empty, (service, token) => service.join(token)),
  endpoint("workspace", empty, (service, token, _input, request) =>
    service.workspace(token, request.headers["x-forge-meeting-only"] !== "1"),
  ),
  endpoint("state", ForgeStateRequest, (service, token, input, request) =>
    service.state(token, input, request.headers["x-forge-meeting-only"] !== "1"),
  ),
  endpoint("action", ForgeAction, (service, token, input) => service.action(token, input)),
  endpoint("claude", ForgeClaudeAction, (service, token, input) => service.claude(token, input)),
  endpoint("agent", ForgeAgentMessage, (service, token, input) => service.agent(token, input)),
  endpoint("preview", ForgePreviewRequest, (service, token, input) =>
    service.preview(token, input.taskId),
  ),
);
