import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSetupError,
  type ProviderAuthState,
  type ServerProvider,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeClaudeSignIn } from "./claudeSignIn.ts";
import type { Member, MeetingError } from "./meeting.ts";

const INSTANCE_ID = ProviderInstanceId.make("claude-david");
const CLAUDE = ProviderDriverKind.make("claudeAgent");
const SIGN_IN_URL = "https://claude.ai/oauth/authorize?code=true&state=test";
const david: Member = {
  identity: "david",
  name: "David",
  role: "developer",
  codeHash: "0".repeat(64),
  providerId: INSTANCE_ID,
  model: "test-model",
};
const reasonOf = <A>(effect: Effect.Effect<A, MeetingError>) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ reason }) => reason),
  );

interface HarnessOptions {
  readonly auth?: ServerProvider["auth"];
  readonly driver?: ProviderDriverKind;
  readonly homeName?: string;
  readonly credentialKey?: string;
  readonly sharedWith?: ProviderInstanceId;
  readonly linkedHome?: boolean;
  readonly hostEnvironment?: NodeJS.ProcessEnv;
  readonly signInUrl?: string;
}

/** The real auth service and flow; only Claude's own process and account check are faked. */
const makeHarness = Effect.fn("claudeSignIn.test.makeHarness")(function* (
  options: HarnessOptions = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "t3-forge-claude-" }),
  );
  const home = path.join(baseDir, "claude-david");
  if (options.linkedHome) {
    const shared = path.join(baseDir, "shared");
    yield* fs.makeDirectory(shared);
    yield* fs.symlink(shared, home);
  }

  let account: ServerProvider["auth"] = options.auth ?? { status: "unauthenticated" };
  const methods: string[] = [];
  const controller = yield* ProviderAuthFlow.make({
    instanceId: INSTANCE_ID,
    credentialBinding: { owner: "provider", key: options.credentialKey ?? `claude:home:${home}` },
    methods: Effect.succeed([
      { id: "claudeai", name: "Claude subscription", description: null, type: "agent" },
    ]),
    authenticate: Effect.fnUntraced(function* (methodId, context) {
      methods.push(`${methodId}:${context.callbackMode}`);
      const pasted = yield* Deferred.make<string>();
      yield* context.setInteraction(
        {
          type: "browser",
          id: context.flowId,
          url: options.signInUrl ?? SIGN_IN_URL,
          requiresConsent: false,
          acceptsCallback: true,
          callbackKind: "code",
        },
        undefined,
        (code) => context.verifying.pipe(Effect.andThen(Deferred.succeed(pasted, code))),
      );
      if ((yield* Deferred.await(pasted)) !== "good-code")
        return yield* new ProviderSetupError({
          instanceId: INSTANCE_ID,
          operation: "start",
          detail: "rejected",
        });
      account = { status: "authenticated", type: "max", email: "private@example.com" };
    }),
    logout: Effect.die("Meeting sign-in must never sign out."),
  });
  const snapshot = Effect.sync((): ServerProvider => ({
    instanceId: INSTANCE_ID,
    driver: CLAUDE,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: account,
    checkedAt: "2026-12-18T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  }));
  const makeInstance = (instanceId: ProviderInstanceId): ProviderInstance => ({
    instanceId,
    driverKind: options.driver ?? CLAUDE,
    displayName: undefined,
    enabled: true,
    auth: controller,
    continuationIdentity: { driverKind: CLAUDE, continuationKey: instanceId },
    snapshot: {
      getSnapshot: snapshot,
      refresh: snapshot,
      streamChanges: Stream.empty,
      applyUsageLimits: () => Effect.void,
      resolveMaintenance: () => Effect.die("unused resolveMaintenance"),
    },
    get orchestrationAdapter(): never {
      throw new Error("Sign-in must not start an adapter session.");
    },
    get textGeneration(): never {
      throw new Error("Sign-in must not generate text.");
    },
  });
  const instances = [
    makeInstance(INSTANCE_ID),
    ...(options.sharedWith ? [makeInstance(options.sharedWith)] : []),
  ];
  const registryChanges = yield* PubSub.unbounded<void>();
  const layerRegistry = Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
    getInstance: (id) => Effect.succeed(instances.find((instance) => instance.instanceId === id)),
    listInstances: Effect.succeed(instances),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.empty,
    subscribeChanges: PubSub.subscribe(registryChanges),
  });
  const layerAuth = Layer.effect(
    ProviderAuthService.ProviderAuthService,
    ProviderAuthService.makeWithRelease(() => Effect.die("No session may be running.")),
  ).pipe(Layer.provide(ProjectionStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))));
  const context = yield* Layer.build(
    Layer.mergeAll(
      ServerConfig.layerTest(baseDir, baseDir),
      ServerSettings.layerTest({
        providerInstances: {
          [INSTANCE_ID]: {
            driver: options.driver ?? CLAUDE,
            config: { homePath: path.join(baseDir, options.homeName ?? "claude-david") },
          },
        },
      }),
      layerAuth,
    ).pipe(Layer.provideMerge(layerRegistry)),
  );
  const signIn = yield* makeClaudeSignIn.pipe(
    Effect.provide(context),
    Effect.provideService(HostProcess.Environment, options.hostEnvironment ?? {}),
  );
  const reached = (phase: ProviderAuthState["phase"]) =>
    controller.subscribe("observer").pipe(
      Stream.filter((state) => state.phase === phase),
      Stream.runHead,
    );
  return { signIn, controller, methods, reached };
});

const layerPlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

it.layer(layerPlatform)("Forge Claude sign-in", (it) => {
  it.effect("signs David in with a pasted code", () =>
    Effect.gen(function* () {
      const { signIn, methods, reached } = yield* makeHarness();
      assert.deepEqual(yield* signIn.run(david, "one", { type: "status" }), {
        status: "signedOut",
      });
      assert.isFalse(yield* signIn.ready(david));
      assert.deepEqual(yield* signIn.run(david, "one", { type: "start" }), { status: "starting" });
      yield* reached("waiting");
      const code = { status: "code", url: SIGN_IN_URL } as const;
      assert.deepEqual(yield* signIn.run(david, "one", { type: "status" }), code);
      assert.deepEqual(yield* signIn.run(david, "one", { type: "start" }), code);
      yield* signIn.run(david, "one", { type: "complete", code: "good-code" });
      yield* reached("succeeded");
      assert.deepEqual(yield* signIn.run(david, "one", { type: "status" }), {
        status: "signedIn",
      });
      assert.isTrue(yield* signIn.ready(david));
      // A signed-in account is never replaced, by this session or another.
      assert.deepEqual(yield* signIn.run(david, "two", { type: "start" }), { status: "signedIn" });
      assert.deepEqual(methods, ["claudeai:client"]);
    }),
  );

  it.effect("keeps a flow to its session until a new session starts its own", () =>
    Effect.gen(function* () {
      const { signIn, methods, reached } = yield* makeHarness();
      yield* signIn.run(david, "one", { type: "start" });
      yield* reached("waiting");
      assert.deepEqual(yield* signIn.run(david, "two", { type: "status" }), {
        status: "signedOut",
      });
      const complete = { type: "complete", code: "good-code" } as const;
      assert.strictEqual(yield* reasonOf(signIn.run(david, "two", complete)), "conflict");
      assert.strictEqual(yield* reasonOf(signIn.run(david, "two", { type: "cancel" })), "conflict");
      assert.isFalse(yield* signIn.ready(david));

      yield* signIn.run(david, "two", { type: "start" });
      yield* reached("waiting");
      assert.strictEqual(yield* reasonOf(signIn.run(david, "one", complete)), "conflict");
      assert.deepEqual(yield* signIn.run(david, "two", { type: "cancel" }), {
        status: "signedOut",
      });
      assert.lengthOf(methods, 2);
    }),
  );

  it.effect("reports a rejected code and an expired sign-in, then allows another try", () =>
    Effect.gen(function* () {
      const { signIn, reached } = yield* makeHarness();
      yield* signIn.run(david, "one", { type: "start" });
      yield* reached("waiting");
      yield* signIn.run(david, "one", { type: "complete", code: "wrong-code" });
      yield* reached("failed");
      assert.deepEqual(yield* signIn.run(david, "one", { type: "status" }), { status: "failed" });
      assert.deepEqual(yield* signIn.run(david, "one", { type: "start" }), { status: "starting" });
      yield* reached("waiting");
      yield* TestClock.adjust("5 minutes");
      yield* reached("failed");
      assert.deepEqual(yield* signIn.run(david, "one", { type: "status" }), { status: "failed" });
    }),
  );

  it.effect("leaves a sign-in started in Settings alone", () =>
    Effect.gen(function* () {
      const { signIn, controller, reached } = yield* makeHarness();
      const { flowId } = yield* controller.start("settings");
      yield* reached("waiting");
      assert.strictEqual(yield* reasonOf(signIn.run(david, "one", { type: "start" })), "conflict");
      assert.strictEqual((yield* controller.cancel("settings", flowId!)).phase, "cancelled");
    }),
  );

  it.effect("never sends a link outside Claude's sign-in hosts", () =>
    Effect.gen(function* () {
      const { signIn, reached } = yield* makeHarness({ signInUrl: "https://claude.ai.evil.test/" });
      yield* signIn.run(david, "one", { type: "start" });
      yield* reached("waiting");
      assert.deepEqual(yield* signIn.run(david, "one", { type: "status" }), { status: "failed" });
    }),
  );

  it.effect("denies every other member", () =>
    Effect.gen(function* () {
      const { signIn, methods } = yield* makeHarness();
      const others: Member[] = [
        { ...david, role: "client" },
        { ...david, identity: "gregor" },
        { ...david, providerId: ProviderInstanceId.make("claudeAgent") },
      ];
      for (const member of others) {
        assert.strictEqual(yield* reasonOf(signIn.run(member, "one", { type: "start" })), "denied");
        assert.strictEqual(yield* reasonOf(signIn.ready(member)), "denied");
      }
      assert.deepEqual(methods, []);
    }),
  );

  it.effect.each<[string, HarnessOptions, MeetingError["reason"]]>([
    ["another driver", { driver: ProviderDriverKind.make("codex") }, "unavailable"],
    ["another home", { homeName: "claude-shared" }, "unavailable"],
    ["a home linked elsewhere", { linkedHome: true }, "unavailable"],
    ["an instance still on its old home", { credentialKey: "claude:home:/old" }, "unavailable"],
    ["a shared home", { sharedWith: ProviderInstanceId.make("claude-other") }, "unavailable"],
    ["a host token", { hostEnvironment: { CLAUDE_CODE_OAUTH_TOKEN: "test" } }, "unavailable"],
    ["an unverified account", { auth: { status: "unknown" } }, "unavailable"],
    ["a host API key", { auth: { status: "authenticated", type: "apiKey" } }, "conflict"],
  ])("fails closed for %s", ([, options, reason]) =>
    Effect.gen(function* () {
      const { signIn, methods } = yield* makeHarness(options);
      assert.strictEqual(yield* reasonOf(signIn.run(david, "one", { type: "start" })), reason);
      assert.strictEqual(yield* reasonOf(signIn.ready(david)), reason);
      assert.deepEqual(methods, []);
    }),
  );
});
