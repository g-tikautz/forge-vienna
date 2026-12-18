import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  ForgeJoin,
  type ForgeAction,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as PayloadSigner from "../auth/PayloadSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { base64UrlDecodeUtf8 } from "../auth/utils.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { threadShellFromProjection } from "../orchestration-v2/ProjectionStore.ts";
import type * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { ClaudeSignIn } from "./claudeSignIn.ts";
import * as ForgeMeeting from "./ForgeMeeting.ts";
import { MeetingConfig, type MeetingError } from "./meeting.ts";

const PROJECT_ID = ProjectId.make("cafe-project");
const RUN_ID = RunId.make("run-1");
const NOW = DateTime.makeUnsafe(0);
const SECRET_INSTRUCTIONS = "internal: rotate the staging key";
const SECRET_COMMAND = "cat internal-notes.txt";

const encodeConfig = Schema.encodeEffect(Schema.fromJsonString(MeetingConfig));
const decodeClaims = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      sub: Schema.String,
      exp: Schema.Number,
      video: Schema.Record(Schema.String, Schema.Unknown),
    }),
  ),
);
const layerPlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const reasonOf = <A>(effect: Effect.Effect<A, MeetingError>) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ reason }) => reason),
  );

const commandItem = (threadId: ThreadId): OrchestrationV2TurnItem => ({
  id: TurnItemId.make("command-1"),
  threadId,
  runId: RUN_ID,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "completed",
  title: null,
  startedAt: NOW,
  completedAt: NOW,
  updatedAt: NOW,
  type: "command_execution",
  input: SECRET_COMMAND,
});

/**
 * The real service and in-memory orchestration over a temporary base directory. Launches record their
 * input instead of creating a worktree, and thread reads return the status a test chooses.
 */
const makeHarness = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-forge-test-" }));
  const baseDir = path.join(root, "home");
  const worktree = path.join(root, "worktree");
  const configPath = path.join(baseDir, "forge-meeting.json");
  yield* fs.makeDirectory(baseDir);
  yield* fs.makeDirectory(worktree);

  const hash = (code: string) =>
    digest.digestHex(Digest.sha256, new TextEncoder().encode(code)).pipe(Effect.orDie);
  const config: MeetingConfig = {
    room: "cafe-room",
    title: "Cafe redesign",
    projectId: PROJECT_ID,
    baseBranch: "main",
    // Tests in this suite share one clock, so a meeting ends an hour after its own harness starts.
    expiresAt: (yield* Clock.currentTimeMillis) + 3_600_000,
    livekit: { url: "wss://livekit.invalid", apiKey: "test-key", apiSecret: "test-secret" },
    members: [
      {
        identity: "ada",
        name: "Ada",
        role: "developer",
        codeHash: yield* hash("ada-code"),
        providerId: ProviderInstanceId.make("codex-ada"),
        model: "ada-model",
      },
      {
        identity: "ben",
        name: "Ben",
        role: "developer",
        codeHash: yield* hash("ben-code"),
        providerId: ProviderInstanceId.make("claude-ben"),
        model: "ben-model",
      },
      { identity: "cleo", name: "Cleo", role: "client", codeHash: yield* hash("cleo-code") },
    ],
    agentHash: yield* hash("agent-code"),
  };
  const writeConfig = (next: MeetingConfig) =>
    encodeConfig(next).pipe(
      Effect.flatMap((json) => fs.writeFileString(configPath, json)),
      Effect.orDie,
    );
  const writeSite = (html: string) =>
    Effect.all([
      fs.writeFileString(path.join(worktree, "index.html"), html),
      fs.writeFileString(path.join(worktree, "styles.css"), "body{}"),
    ]).pipe(Effect.orDie);
  yield* writeConfig(config);
  yield* writeSite("<h1>Draft</h1>");

  const launches: ThreadLaunchService.ThreadLaunchInput[] = [];
  const threads = new Map<ThreadId, OrchestrationV2ThreadProjection>();
  let status: OrchestrationV2ThreadShell["status"] = "running";
  const layerOrchestration = makeScheduledTaskServiceLayer({
    decorateLaunch: (real) => ({
      ...real,
      checkWorktreeBase: () => Effect.void,
      launch: (input) =>
        Effect.sync(() => {
          launches.push(input);
          const threadId = ThreadId.make(`thread-${launches.length}`);
          const result = makeStubLaunchResult(threadId, input);
          const projection = {
            ...result.projection,
            thread: { ...result.projection.thread, worktreePath: worktree },
            turnItems: [commandItem(threadId)],
          };
          threads.set(threadId, projection);
          return { ...result, projection };
        }),
    }),
  });
  const layerThreadReads = Layer.effect(
    Orchestrator.OrchestratorV2,
    Effect.map(Orchestrator.OrchestratorV2, (real) => ({
      ...real,
      getThreadShell: (threadId) =>
        Effect.sync(() => {
          const projection = threads.get(threadId);
          return projection
            ? { ...threadShellFromProjection(projection), status, latestRunId: RUN_ID }
            : null;
        }),
      getThreadRecords: (threadId) =>
        Effect.fromNullishOr(threads.get(threadId)).pipe(Effect.orDie),
    })),
  );
  const layerBoundaries = Layer.mergeAll(
    ServerConfig.layerTest(root, baseDir),
    EnvironmentAuth.layer.pipe(
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provide(SqlitePersistence.layerMemory),
      Layer.provide(ServerSecretStore.layer),
      Layer.provide(ServerEnvironment.layerIdentity),
      Layer.provide(ServerConfig.layerTest(root, baseDir)),
    ),
    Layer.succeed(ClaudeSignIn, {
      ready: () => Effect.succeed(false),
      run: () => Effect.succeed({ status: "signedOut" as const }),
    }),
    Layer.succeed(ServerEnvironment.ServerEnvironment, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("test-environment")),
      getDescriptor: Effect.die("unused ServerEnvironment.getDescriptor"),
    }),
    layerThreadReads,
  ).pipe(Layer.provideMerge(layerOrchestration));
  const restart = Layer.build(ForgeMeeting.layer.pipe(Layer.provide(layerBoundaries))).pipe(
    Effect.flatMap((context) => ForgeMeeting.ForgeMeeting.pipe(Effect.provide(context))),
  );
  const meeting = yield* restart;
  const login = (code: string) => meeting.login(code).pipe(Effect.map(({ token }) => token));
  const requestTask = Effect.fnUntraced(function* (token: string) {
    yield* meeting.agent("agent-code", {
      type: "request",
      room: config.room,
      title: "Add opening hours",
      notes: ["Visible on the home page"],
      task: SECRET_INSTRUCTIONS,
    });
    const [task] = (yield* meeting.state(token, { inCall: true })).tasks;
    assert.isDefined(task);
    return task.id;
  });

  return {
    meeting,
    restart,
    config,
    configPath,
    writeConfig,
    writeSite,
    worktree,
    launches,
    login,
    requestTask,
    hash,
    root,
    setThreadStatus: (next: OrchestrationV2ThreadShell["status"]) => {
      status = next;
    },
  };
});

it.layer(layerPlatform)("ForgeMeeting", (it) => {
  it.effect("keeps the agent code and member sessions from standing in for each other", () =>
    Effect.gen(function* () {
      const { meeting, config, login } = yield* makeHarness;
      assert.equal(yield* reasonOf(meeting.login("agent-code")), "unauthorized");
      assert.equal(yield* reasonOf(meeting.state("agent-code", { inCall: false })), "unauthorized");
      assert.equal(
        yield* reasonOf(meeting.action("agent-code", { type: "request", title: "Hi" })),
        "unauthorized",
      );

      const developer = yield* login("ada-code");
      const summary = { type: "summary", room: config.room, summary: "Agreed scope" } as const;
      assert.equal(yield* reasonOf(meeting.agent(developer, summary)), "unauthorized");
      assert.equal(
        yield* reasonOf(meeting.agent("agent-code", { ...summary, room: "other-room" })),
        "unauthorized",
      );
      assert.equal((yield* meeting.state(developer, { inCall: false })).summary, "");

      yield* meeting.agent("agent-code", summary);
      assert.equal((yield* meeting.state(developer, { inCall: false })).summary, "Agreed scope");
    }),
  );

  it.effect("lets a client request work but not control it", () =>
    Effect.gen(function* () {
      const { meeting, launches, login, requestTask } = yield* makeHarness;
      const client = yield* login("cleo-code");
      const taskId = yield* requestTask(client);
      assert.equal(yield* reasonOf(meeting.claude(client, { type: "status" })), "denied");
      const controls: ReadonlyArray<ForgeAction> = [
        { type: "start", taskId },
        { type: "assign", taskId, owner: "ada" },
        { type: "share", taskId, draftId: "0".repeat(64) },
        { type: "dismiss", taskId },
        { type: "restore", taskId },
        { type: "reopen", taskId },
      ];
      for (const control of controls)
        assert.equal(yield* reasonOf(meeting.action(client, control)), "denied", control.type);
      assert.lengthOf(launches, 0);

      yield* meeting.action(client, { type: "request", title: "Bigger logo" });
      const { tasks } = yield* meeting.state(client, { inCall: true });
      assert.deepEqual(
        tasks.map(({ title, status, owner }) => ({ title, status, owner })),
        [
          { title: "Bigger logo", status: "requested", owner: null },
          { title: "Add opening hours", status: "requested", owner: null },
        ],
      );
    }),
  );

  it.effect("gives only developers the assistant log and a private way into the workspace", () =>
    Effect.gen(function* () {
      const { meeting, config, writeConfig, login, requestTask } = yield* makeHarness;
      const developer = yield* login("ada-code");
      const client = yield* login("cleo-code");
      yield* meeting.agent("agent-code", {
        type: "log",
        room: config.room,
        kind: "heard",
        text: "Make it blue",
      });
      const view = yield* meeting.state(developer, { inCall: true });
      assert.deepEqual(
        view.assistantLog?.map(({ kind, text }) => ({ kind, text })),
        [{ kind: "heard", text: "Make it blue" }],
      );
      const clientView = yield* meeting.state(client, { inCall: true });
      assert.notProperty(clientView, "assistantLog");
      assert.notProperty(clientView, "workspace");

      assert.equal(yield* reasonOf(meeting.workspace(client, true)), "denied");
      assert.equal(yield* reasonOf(meeting.workspace(developer, false)), "denied");
      const workspaceUrl = "https://host.tailnet.test:8443";
      yield* writeConfig({ ...config, workspaceUrl });
      assert.equal(yield* reasonOf(meeting.workspace(client, false)), "denied");
      const { url } = yield* meeting.workspace(developer, false);
      assert.match(url, /^https:\/\/host\.tailnet\.test:8443\/pair#token=\w+$/);

      const taskId = yield* requestTask(developer);
      yield* meeting.action(developer, { type: "start", taskId });
      const remote = yield* meeting.state(developer, { inCall: true });
      assert.equal(
        remote.tasks[0]?.developer?.threadPath,
        `${workspaceUrl}/test-environment/thread-1`,
      );
    }),
  );

  it.effect("launches a claim in a worktree on the claiming developer's provider", () =>
    Effect.gen(function* () {
      const { meeting, config, launches, login, requestTask } = yield* makeHarness;
      const ada = yield* login("ada-code");
      const ben = yield* login("ben-code");
      const client = yield* login("cleo-code");
      const taskId = yield* requestTask(ada);

      assert.equal(
        yield* reasonOf(meeting.action(ada, { type: "assign", taskId, owner: "cleo" })),
        "denied",
      );
      yield* meeting.action(ada, { type: "assign", taskId, owner: "ben" });
      assert.equal(yield* reasonOf(meeting.action(ada, { type: "start", taskId })), "conflict");
      yield* meeting.action(ben, { type: "start", taskId });
      assert.equal(yield* reasonOf(meeting.action(ben, { type: "start", taskId })), "conflict");

      assert.lengthOf(launches, 1);
      const launch = launches[0];
      assert.isDefined(launch);
      assert.equal(launch.projectId, config.projectId);
      assert.deepEqual(launch.modelSelection, {
        instanceId: ProviderInstanceId.make("claude-ben"),
        model: "ben-model",
      });
      assert.deepEqual(launch.workspaceStrategy, { type: "worktree", baseRef: "main" });
      assert.equal(launch.runtimeMode, "auto-accept-edits");
      assert.include(launch.initialMessage?.text, SECRET_INSTRUCTIONS);

      const developerView = yield* meeting.state(ben, { inCall: true, taskId });
      assert.isNull(developerView.tasks[0]?.developer?.threadPath);
      const workspace = yield* meeting.state(ben, { inCall: true, taskId }, true);
      assert.equal(workspace.tasks[0]?.developer?.threadPath, "/test-environment/thread-1");
      assert.equal(developerView.tasks[0]?.developer?.instructions, SECRET_INSTRUCTIONS);
      assert.isTrue(
        developerView.tasks[0]?.developer?.activity.some(({ detail }) => detail === SECRET_COMMAND),
      );

      const [clientTask] = (yield* meeting.state(client, { inCall: true, taskId })).tasks;
      assert.isDefined(clientTask);
      assert.equal(clientTask.status, "working");
      assert.sameMembers(Object.keys(clientTask), [
        "id",
        "title",
        "notes",
        "source",
        "owner",
        "status",
        "updatedAt",
      ]);
    }),
  );

  it.effect("gives judges read-only meeting threads and publishes successful demo changes", () =>
    Effect.gen(function* () {
      const {
        meeting,
        config,
        login,
        writeConfig,
        writeSite,
        setThreadStatus,
        launches,
        requestTask,
      } = yield* makeHarness;
      const [ada, ...others] = config.members;
      assert.isDefined(ada);
      yield* writeConfig({
        ...config,
        demoMode: true,
        workspaceUrl: "https://host.tailnet.test:8443",
        members: [{ ...ada, name: "Gregor", identity: "gregor", model: "grok-test" }, ...others],
      });
      const judge = yield* login("cleo-code");
      const developer = yield* login("ada-code");
      const taskId = yield* requestTask(judge);
      assert.lengthOf(launches, 1);
      assert.equal(launches[0]?.modelSelection.model, "grok-test");
      const view = yield* meeting.state(judge, { inCall: true, taskId });
      assert.equal(
        view.participants.find(({ identity }) => identity === view.self)?.role,
        "client",
      );
      assert.notProperty(view, "workspace");
      const [task] = view.tasks;
      assert.equal(task?.status, "working");
      assert.equal(task?.owner, "gregor");
      assert.equal(task?.observer?.model, "grok-test");
      assert.isTrue(task?.observer?.activity.some(({ kind }) => kind === "started"));
      assert.notProperty(task, "developer");
      assert.notInclude(JSON.stringify(view), SECRET_INSTRUCTIONS);
      assert.notInclude(JSON.stringify(view), SECRET_COMMAND);
      assert.equal(yield* reasonOf(meeting.workspace(judge, false)), "denied");
      assert.equal(yield* reasonOf(meeting.action(judge, { type: "start", taskId })), "denied");
      assert.equal(
        yield* reasonOf(meeting.action(developer, { type: "assign", taskId, owner: "ben" })),
        "denied",
      );
      assert.equal(yield* reasonOf(meeting.preview(judge, taskId)), "denied");

      setThreadStatus("completed");
      const published = yield* meeting.state(judge, { inCall: true, taskId });
      assert.equal(published.tasks[0]?.status, "approved");
      assert.isString(published.liveRevision);
      assert.isTrue(
        published.tasks[0]?.observer?.activity.some(({ kind }) => kind === "published"),
      );
      yield* writeSite("<h1>Unpublished edit</h1>");
      assert.equal((yield* meeting.preview(judge)).html, "<h1>Draft</h1>");
      assert.equal(
        (yield* meeting.state(judge, { inCall: true })).liveRevision,
        published.liveRevision,
      );
      const reviewId = published.tasks[0]?.reviewId;
      assert.isDefined(reviewId);
      assert.equal(
        yield* reasonOf(meeting.action(judge, { type: "approve", taskId, reviewId })),
        "denied",
      );

      setThreadStatus("running");
      yield* meeting.action(judge, { type: "request", title: "Typed request" });
      assert.lengthOf(launches, 2);
      assert.equal(launches[1]?.modelSelection.model, "grok-test");
      assert.equal((yield* meeting.preview(judge)).html, "<h1>Draft</h1>");
      setThreadStatus("completed");
      assert.equal((yield* meeting.preview(judge)).html, "<h1>Unpublished edit</h1>");
    }),
  );

  it.effect("persists the developer's Mazed switch and rejects writes while it is off", () =>
    Effect.gen(function* () {
      const { meeting, config, login, restart } = yield* makeHarness;
      const developer = yield* login("ada-code");
      const client = yield* login("cleo-code");
      const settings = { type: "settings", room: config.room } as const;
      assert.deepEqual(yield* meeting.agent("agent-code", settings), { enabled: true });
      assert.equal(
        yield* reasonOf(meeting.action(client, { type: "assistant", enabled: false })),
        "denied",
      );
      yield* meeting.action(developer, { type: "assistant", enabled: false });
      const resumed = yield* restart;
      assert.deepEqual(yield* resumed.agent("agent-code", settings), { enabled: false });
      assert.isFalse((yield* resumed.state(client, { inCall: true })).assistantEnabled);
      assert.equal(
        yield* reasonOf(
          resumed.agent("agent-code", { ...settings, type: "summary", summary: "Hi" }),
        ),
        "denied",
      );
      yield* resumed.action(developer, { type: "assistant", enabled: true });
      assert.deepEqual(yield* resumed.agent("agent-code", settings), { enabled: true });
    }),
  );

  it.effect("shows a client only the snapshot a developer shared", () =>
    Effect.gen(function* () {
      const { meeting, login, requestTask, setThreadStatus, writeSite } = yield* makeHarness;
      const developer = yield* login("ada-code");
      const client = yield* login("cleo-code");
      const taskId = yield* requestTask(developer);
      yield* meeting.action(developer, { type: "start", taskId });
      assert.equal(
        yield* reasonOf(
          meeting.action(developer, { type: "share", taskId, draftId: "0".repeat(64) }),
        ),
        "conflict",
      );

      setThreadStatus("completed");
      const { html, draftId } = yield* meeting.preview(developer, taskId);
      assert.equal(html, "<h1>Draft</h1>");
      assert.isDefined(draftId);
      assert.equal(yield* reasonOf(meeting.preview(client, taskId)), "denied");
      assert.equal(
        yield* reasonOf(meeting.action(client, { type: "approve", taskId, reviewId: "unknown" })),
        "conflict",
      );

      yield* writeSite("<h1>Other draft</h1>");
      assert.equal(
        yield* reasonOf(meeting.action(developer, { type: "share", taskId, draftId })),
        "conflict",
      );
      yield* writeSite(html);
      yield* meeting.action(developer, { type: "share", taskId, draftId });
      const reviewId = (yield* meeting.state(client, { inCall: true })).tasks[0]?.reviewId;
      assert.isDefined(reviewId);
      yield* writeSite("<h1>Unshared edit</h1>");
      assert.deepEqual(yield* meeting.preview(client, taskId), {
        html: "<h1>Draft</h1>",
        css: "body{}",
      });

      assert.equal(
        yield* reasonOf(meeting.action(developer, { type: "approve", taskId, reviewId })),
        "denied",
      );
      yield* meeting.action(client, { type: "approve", taskId, reviewId });
      assert.equal((yield* meeting.state(client, { inCall: true })).tasks[0]?.status, "approved");

      yield* meeting.action(developer, { type: "reopen", taskId });
      assert.equal(yield* reasonOf(meeting.preview(client, taskId)), "denied");
      const next = yield* meeting.preview(developer, taskId);
      assert.isDefined(next.draftId);
      yield* meeting.action(developer, { type: "share", taskId, draftId: next.draftId });
      assert.equal(
        yield* reasonOf(meeting.action(client, { type: "approve", taskId, reviewId })),
        "conflict",
      );
    }),
  );

  it.effect("refuses to share a page that links outside the worktree", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { meeting, login, requestTask, setThreadStatus, root, worktree } = yield* makeHarness;
      const developer = yield* login("ada-code");
      const taskId = yield* requestTask(developer);
      yield* meeting.action(developer, { type: "start", taskId });
      setThreadStatus("completed");

      const secret = path.join(root, "host-secret");
      const page = path.join(worktree, "index.html");
      yield* fs.writeFileString(secret, "host secret");
      for (const link of [fs.symlink, fs.link]) {
        yield* fs.remove(page);
        yield* link(secret, page);
        assert.equal(
          yield* reasonOf(
            meeting.action(developer, { type: "share", taskId, draftId: "0".repeat(64) }),
          ),
          "preview",
        );
      }
      assert.equal((yield* meeting.state(developer, { inCall: true })).tasks[0]?.status, "review");
    }),
  );

  it.effect("signs call credentials for one member, one room and no longer than the meeting", () =>
    Effect.gen(function* () {
      const { meeting, config, login } = yield* makeHarness;
      const client = yield* login("cleo-code");
      yield* TestClock.setTime(config.expiresAt - 60_000);
      const { token } = yield* meeting
        .join(client)
        .pipe(Effect.flatMap(Schema.decodeUnknownEffect(ForgeJoin)));
      const [header = "", payload = "", signature = ""] = token.split(".");
      const signer = yield* PayloadSigner.fromSecret(
        new TextEncoder().encode(config.livekit.apiSecret),
      );
      assert.isTrue(yield* signer.verify(`${header}.${payload}`, signature));

      const claims = yield* decodeClaims(base64UrlDecodeUtf8(payload));
      assert.equal(claims.sub, "cleo");
      assert.equal(claims.exp, config.expiresAt / 1000);
      assert.deepEqual(claims.video, {
        room: config.room,
        roomJoin: true,
        canPublish: true,
        canPublishData: false,
        canSubscribe: true,
        canPublishSources: ["microphone", "screen_share", "screen_share_audio"],
      });
    }),
  );

  it.effect(
    "restores only active grants after a restart without faking presence or storing tokens",
    () =>
      Effect.gen(function* () {
        const { meeting, login, restart, root } = yield* makeHarness;
        const first = yield* login("ada-code");
        const developer = yield* login("ada-code");
        const client = yield* login("cleo-code");
        yield* meeting.state(client, { inCall: true });
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const grants = yield* fs.readFileString(
          path.join(root, "home", "userdata", "forge", "sessions.json"),
        );
        assert.notInclude(grants, developer);
        assert.notInclude(grants, client);
        assert.notInclude(grants, "cleo-code");

        const resumed = yield* restart;
        const room = yield* resumed.state(developer, { inCall: true });
        assert.isFalse(room.participants.find((person) => person.identity === "cleo")?.online);
        assert.equal(yield* reasonOf(resumed.join(first)), "unauthorized");
        yield* resumed.logout(client);
        assert.equal(yield* reasonOf((yield* restart).join(client)), "unauthorized");
      }),
  );

  it.effect("cuts off open sessions when the host changes, ends or outlives the meeting", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { meeting, config, configPath, writeConfig, login, hash } = yield* makeHarness;
      const developer = yield* login("ada-code");
      const client = yield* login("cleo-code");
      const probe = (token: string) => reasonOf(meeting.state(token, { inCall: true }));

      yield* writeConfig({
        ...config,
        members: config.members.filter(({ identity }) => identity !== "cleo"),
      });
      assert.equal(yield* probe(client), "unauthorized");
      yield* meeting.state(developer, { inCall: true });

      const rotated = yield* hash("ada-new-code");
      yield* writeConfig({
        ...config,
        members: config.members.map((member) =>
          member.identity === "ada" ? { ...member, codeHash: rotated } : member,
        ),
      });
      assert.equal(yield* probe(developer), "unauthorized");

      yield* writeConfig({ ...config, room: "next-room" });
      assert.equal(yield* probe(client), "unauthorized");

      yield* writeConfig(config);
      const current = yield* login("cleo-code");
      yield* meeting.logout(current);
      assert.equal(yield* probe(current), "unauthorized");

      const last = yield* login("cleo-code");
      yield* TestClock.setTime(config.expiresAt);
      assert.equal(yield* probe(last), "inactive");
      assert.equal(yield* reasonOf(meeting.join(last)), "inactive");
      assert.equal(yield* reasonOf(meeting.login("cleo-code")), "inactive");

      yield* writeConfig({ ...config, expiresAt: config.expiresAt + 3_600_000 });
      const extended = yield* login("cleo-code");
      yield* fs.remove(configPath);
      assert.equal(yield* probe(extended), "inactive");
      yield* writeConfig({ ...config, expiresAt: config.expiresAt + 3_600_000 });
      assert.equal(yield* probe(extended), "unauthorized");
      assert.equal(yield* probe(last), "unauthorized");
    }),
  );
});
