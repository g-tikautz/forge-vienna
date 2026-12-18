import {
  type ForgeClaudeAction,
  type ForgeClaudeState,
  type ProviderAuthState,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { claudeSignInUrl } from "../provider/ClaudeAuth.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { MeetingError, type Member } from "./meeting.ts";

const IDENTITY = "david";
const HOME_NAME = "claude-david";
const INSTANCE_ID = ProviderInstanceId.make("claude-david");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
/** Sign-ins that can belong to someone else: a host key, a cloud backend, or a proxy. */
const FOREIGN_AUTH_TYPES = new Set(["apiKey", "bedrock", "customEndpoint"]);
// Overrides the account saved in the config directory, and the provider reports it as a subscription.
const TOKEN_VARIABLE = "CLAUDE_CODE_OAUTH_TOKEN";

const decodeHome = Schema.decodeUnknownOption(Schema.Struct({ homePath: Schema.String }));
const unavailable = (cause?: unknown) =>
  new MeetingError({ reason: "unavailable", ...(cause === undefined ? {} : { cause }) });
const conflict = (cause?: unknown) =>
  new MeetingError({ reason: "conflict", ...(cause === undefined ? {} : { cause }) });

/** A flow ID is only visible to the session that started the flow. */
const ownsActiveFlow = (
  state: ProviderAuthState,
): state is ProviderAuthState & { readonly flowId: string } =>
  state.flowId !== null &&
  (state.phase === "starting" || state.phase === "waiting" || state.phase === "verifying");

/** Lets David sign his dedicated Claude instance in from the meeting page, and nothing else. */
export const makeClaudeSignIn = Effect.gen(function* () {
  const { baseDir } = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const providerAuth = yield* ProviderAuthService.ProviderAuthService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hostEnvironment = yield* HostProcess.Environment;
  const lock = yield* Semaphore.make(1);
  let flowOwner: string | undefined;

  const resolveInstance = Effect.fn("ForgeClaude.resolveInstance")(function* (member: Member) {
    if (
      member.role !== "developer" ||
      member.identity !== IDENTITY ||
      member.providerId !== INSTANCE_ID
    )
      return yield* new MeetingError({ reason: "denied" });

    const { providerInstances } = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
    const configured = providerInstances[INSTANCE_ID];
    const home = path.resolve(baseDir, HOME_NAME);
    const configuredHome = decodeHome(configured?.config);
    if (
      configured?.driver !== CLAUDE_DRIVER ||
      Option.isNone(configuredHome) ||
      configuredHome.value.homePath.trim() !== home ||
      hostEnvironment[TOKEN_VARIABLE] ||
      configured.environment?.some(({ name }) => name === TOKEN_VARIABLE)
    )
      return yield* unavailable();

    // A link in place of the directory would sign in to, or reveal, another Claude account.
    const realHome = path.join(
      yield* fs.realPath(baseDir).pipe(Effect.mapError(unavailable)),
      HOME_NAME,
    );
    const actualHome = yield* fs.realPath(home).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.succeed(realHome)
            : Effect.fail(unavailable(cause)),
      }),
    );
    if (actualHome !== realHome) return yield* unavailable();

    // The running instance can lag behind settings, so its own credential directory must match too.
    const credentialKeys = new Set([`claude:home:${home}`, `claude:home:${realHome}`]);
    const usesHome = (instance: ProviderInstance) =>
      credentialKeys.has(instance.auth?.credentialBinding?.key ?? "");
    const instances = yield* registry.listInstances;
    const instance = instances.find(({ instanceId }) => instanceId === INSTANCE_ID);
    if (
      instance?.driverKind !== CLAUDE_DRIVER ||
      !instance.enabled ||
      instances.filter(usesHome).length !== 1 ||
      !usesHome(instance)
    )
      return yield* unavailable();
    return instance;
  });

  const flowState = (owner: string) =>
    providerAuth
      .subscribe({ instanceId: INSTANCE_ID }, owner)
      .pipe(
        Stream.runHead,
        Effect.mapError(unavailable),
        Effect.flatMap(
          Option.match({ onNone: () => Effect.fail(unavailable()), onSome: Effect.succeed }),
        ),
      );

  const isSignedIn = Effect.fn("ForgeClaude.isSignedIn")(function* (
    { snapshot }: ProviderInstance,
    fresh: boolean,
  ) {
    const cached = fresh ? undefined : (yield* snapshot.getSnapshot).auth;
    const auth =
      cached === undefined || cached.status === "unknown" ? (yield* snapshot.refresh).auth : cached;
    if (auth.status === "unknown") return yield* unavailable();
    if (auth.status === "unauthenticated") return false;
    if (auth.type === undefined || FOREIGN_AUTH_TYPES.has(auth.type)) return yield* conflict();
    return true;
  });

  const view = Effect.fn("ForgeClaude.view")(function* (
    instance: ProviderInstance,
    state: ProviderAuthState,
  ): Effect.fn.Return<ForgeClaudeState, MeetingError> {
    if (ownsActiveFlow(state)) {
      if (state.phase !== "waiting")
        return { status: state.phase === "starting" ? "starting" : "verifying" };
      const interaction = state.interaction;
      const url =
        interaction?.type === "browser" &&
        interaction.acceptsCallback &&
        interaction.callbackKind === "code"
          ? claudeSignInUrl(interaction.url)
          : undefined;
      return url === undefined ? { status: "failed" } : { status: "code", url };
    }
    if (yield* isSignedIn(instance, false)) return { status: "signedIn" };
    const ended = state.phase === "failed" || state.phase === "succeeded";
    return { status: ended && state.flowId !== null ? "failed" : "signedOut" };
  });

  const start = Effect.fn("ForgeClaude.start")(function* (
    instance: ProviderInstance,
    owner: string,
  ): Effect.fn.Return<ForgeClaudeState, MeetingError> {
    const current = yield* flowState(owner);
    if (ownsActiveFlow(current)) return yield* view(instance, current);
    // David has one meeting session, so a new one replaces the sign-in its predecessor left behind.
    // A sign-in started in Settings is never recorded here and stays untouched.
    if (flowOwner !== undefined && flowOwner !== owner) {
      const previous = yield* flowState(flowOwner);
      if (ownsActiveFlow(previous))
        yield* providerAuth
          .cancel({ instanceId: INSTANCE_ID, flowId: previous.flowId }, flowOwner)
          .pipe(Effect.mapError(conflict));
    }
    if (yield* isSignedIn(instance, true)) return { status: "signedIn" };
    flowOwner = owner;
    const started = yield* providerAuth
      .start({ instanceId: INSTANCE_ID, methodId: "claudeai", callbackMode: "client" }, owner)
      .pipe(Effect.mapError(conflict));
    return yield* view(instance, started);
  });

  const run = Effect.fn("ForgeClaude.run")(function* (
    member: Member,
    ownerSessionId: string,
    input: ForgeClaudeAction,
  ): Effect.fn.Return<ForgeClaudeState, MeetingError> {
    const instance = yield* resolveInstance(member);
    const owner = `forge:${ownerSessionId}`;
    if (input.type === "status") return yield* view(instance, yield* flowState(owner));
    if (input.type === "start") return yield* start(instance, owner).pipe(lock.withPermits(1));

    const state = yield* flowState(owner);
    if (!ownsActiveFlow(state)) return yield* conflict();
    const target = { instanceId: INSTANCE_ID, flowId: state.flowId };
    const next =
      input.type === "complete"
        ? providerAuth.complete({ ...target, callbackUrl: input.code }, owner)
        : providerAuth.cancel(target, owner);
    return yield* view(instance, yield* next.pipe(Effect.mapError(conflict)));
  });

  const ready = Effect.fn("ForgeClaude.ready")(function* (member: Member) {
    const instance = yield* resolveInstance(member);
    if (instance.auth?.isChangingCredentials && (yield* instance.auth.isChangingCredentials))
      return false;
    return yield* isSignedIn(instance, false);
  });

  return { run, ready };
});

export class ClaudeSignIn extends Context.Service<
  ClaudeSignIn,
  Effect.Success<typeof makeClaudeSignIn>
>()("t3/forge/claudeSignIn") {}
export const layer = Layer.effect(ClaudeSignIn, makeClaudeSignIn);
