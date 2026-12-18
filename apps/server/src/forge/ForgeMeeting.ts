import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CommandId,
  type ForgeAction,
  type ForgeActivity,
  type ForgeClaudeAction,
  type ForgeClaudeState,
  type ForgeAgentMessage,
  type ForgeMeetingState,
  type ForgePreview,
  type ForgePreviewResponse,
  type ForgeStateRequest,
  type ForgeTask,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { base64UrlEncode } from "../auth/utils.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import {
  activityFor,
  Board,
  canRetry,
  demoOwner,
  MeetingConfig,
  MeetingError,
  type Member,
  newRequest,
  type Request,
  requestStatus,
  roomCredentials,
  threadMessage,
} from "./meeting.ts";
import { ClaudeSignIn } from "./claudeSignIn.ts";
import { readPreview } from "./preview.ts";

type Result<T> = Effect.Effect<T, MeetingError>;
export class ForgeMeeting extends Context.Service<
  ForgeMeeting,
  {
    readonly login: (code: string) => Result<{ token: string }>;
    readonly logout: (token: string) => Result<void>;
    readonly state: (
      token: string,
      input: ForgeStateRequest,
      onHost?: boolean,
    ) => Result<ForgeMeetingState>;
    readonly claude: (token: string, input: ForgeClaudeAction) => Result<ForgeClaudeState>;
    readonly join: (token: string) => Result<{ url: string; token: string }>;
    readonly workspace: (token: string, onHost: boolean) => Result<{ url: string }>;
    readonly action: (token: string, input: ForgeAction) => Result<void>;
    readonly agent: (
      token: string,
      input: ForgeAgentMessage,
    ) => Result<void | { enabled: boolean }>;
    readonly preview: (token: string, taskId?: string) => Result<ForgePreviewResponse>;
  }
>()("t3/forge/ForgeMeeting") {}

const decodeConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(MeetingConfig));
const encodeBoard = Schema.encodeEffect(Schema.fromJsonString(Board));
const decodeBoard = Schema.decodeUnknownEffect(Schema.fromJsonString(Board));
const utf8 = (text: string) => new TextEncoder().encode(text);
const matches = (left: string, right: string) => Mac.timingSafeEqual(utf8(left), utf8(right));
const unavailable = (cause: unknown) => new MeetingError({ reason: "unavailable", cause });
const forbidden = new MeetingError({ reason: "denied" });
const stale = new MeetingError({ reason: "conflict" });
const unauthorized = new MeetingError({ reason: "unauthorized" });

const Grant = Schema.Struct({
  identity: Schema.String,
  tokenHash: Schema.String,
  codeHash: Schema.String,
  room: Schema.String,
  projectId: Schema.String,
  agentHash: Schema.String,
  role: Schema.Literals(["developer", "client"]),
});
const grants = Schema.fromJsonString(Schema.Array(Grant));
const encodeGrants = Schema.encodeEffect(grants);
const decodeGrants = Schema.decodeUnknownEffect(grants);
type Session = typeof Grant.Type & {
  lastSeen: number;
  inCall: boolean;
};

const make = Effect.gen(function* () {
  const { baseDir, stateDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digester = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const mac = yield* Mac.Mac;
  const files = Context.make(FileSystem.FileSystem, fs).pipe(Context.add(Path.Path, path));
  const site = (root: string) => readPreview(root).pipe(Effect.provide(files));
  const threads = yield* Orchestrator.OrchestratorV2;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const lock = yield* Semaphore.make(1);
  const sessionLock = yield* Semaphore.make(1);
  let sessions = new Map<string, Session>();
  const signIn = yield* ClaudeSignIn;
  const hash = (value: string) => digester.digestHex(Digest.sha256, utf8(value));
  const draftId = ({ html, css }: ForgePreview) => hash(`${html.length}:${html}${css}`);

  // An HTTP server restart should not interrupt an active LiveKit call. Only hashes survive
  // a restart, and presence comes from the next successful browser heartbeat.
  const grantPath = path.join(stateDir, "forge", "sessions.json");
  const restore = yield* Effect.cached(
    fs.readFileString(grantPath).pipe(
      Effect.flatMap(decodeGrants),
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound" ? Effect.succeed([]) : Effect.fail(unavailable(cause)),
        SchemaError: (cause) => Effect.fail(unavailable(cause)),
      }),
      Effect.map((stored) => {
        for (const grant of stored) {
          sessions.set(grant.identity, { ...grant, lastSeen: -Infinity, inCall: false });
        }
      }),
    ),
  );
  const replaceSessions = Effect.fn("ForgeMeeting.replaceSessions")(
    function* (next: Map<string, Session>) {
      const contents = yield* encodeGrants([...next.values()]);
      yield* writeFileStringAtomically({ filePath: grantPath, contents }).pipe(
        Effect.provide(files),
      );
      sessions = next;
    },
    Effect.mapError(unavailable),
    Effect.uninterruptible,
  );
  const clearSessions = () => (sessions.size ? replaceSessions(new Map()) : Effect.void);

  // Replacing or removing the host's meeting file revokes access, including open browser sessions.
  const readConfig = Effect.fn("ForgeMeeting.readConfig")(function* () {
    yield* restore;
    const config = yield* fs.readFileString(path.join(baseDir, "forge-meeting.json")).pipe(
      Effect.flatMap(decodeConfig),
      Effect.tapError(clearSessions),
      Effect.mapError((cause) => new MeetingError({ reason: "inactive", cause })),
    );
    if (
      config.expiresAt <= (yield* Clock.currentTimeMillis) ||
      config.members.some(
        (member) =>
          member.providerId === "claude-david" &&
          (member.role !== "developer" || member.identity !== "david"),
      )
    ) {
      yield* clearSessions();
      return yield* new MeetingError({ reason: "inactive" });
    }
    const remaining = new Map<string, Session>();
    for (const member of config.members) {
      const current = sessionFor(config, member);
      if (current) remaining.set(member.identity, current);
    }
    if (remaining.size !== sessions.size) yield* replaceSessions(remaining);
    return config;
  });
  const sessionFor = (config: MeetingConfig, member: Member) => {
    const session = sessions.get(member.identity);
    return session?.room === config.room &&
      session.codeHash === member.codeHash &&
      session.projectId === config.projectId &&
      session.agentHash === config.agentHash &&
      session.role === member.role
      ? session
      : undefined;
  };
  const lookup = Effect.fn("ForgeMeeting.lookup")(function* (token: string) {
    const config = yield* readConfig();
    const tokenHash = yield* hash(token);
    for (const member of config.members) {
      const session = sessionFor(config, member);
      if (session && matches(session.tokenHash, tokenHash)) return { config, member, session };
    }
    return yield* unauthorized;
  });
  const authenticate = (token: string) => lookup(token).pipe(sessionLock.withPermits(1));
  const login = Effect.fn("ForgeMeeting.login")(function* (code: string) {
    const config = yield* readConfig();
    const codeHash = yield* hash(code);
    const member = config.members.find((candidate) => matches(candidate.codeHash, codeHash));
    if (!member) return yield* unauthorized;
    const token = base64UrlEncode(yield* random.randomBytes(32));
    yield* replaceSessions(
      new Map(sessions).set(member.identity, {
        identity: member.identity,
        tokenHash: yield* hash(token),
        codeHash,
        room: config.room,
        agentHash: config.agentHash,
        projectId: config.projectId,
        role: member.role,
        lastSeen: yield* Clock.currentTimeMillis,
        inCall: false,
      }),
    );
    return { token };
  }, sessionLock.withPermits(1));
  const logout = Effect.fn("ForgeMeeting.logout")(function* (token: string) {
    const { member } = yield* lookup(token);
    const next = new Map(sessions);
    next.delete(member.identity);
    yield* replaceSessions(next);
  }, sessionLock.withPermits(1));
  const claude = Effect.fn("ForgeMeeting.claude")(function* (
    token: string,
    input: ForgeClaudeAction,
  ) {
    const { member, session } = yield* authenticate(token);
    if (member.role !== "developer" || member.providerId !== "claude-david")
      return yield* forbidden;
    return yield* signIn.run(member, session.tokenHash, input);
  });
  const join = Effect.fn("ForgeMeeting.join")(function* (token: string) {
    const { config, member } = yield* authenticate(token);
    const board = yield* read(config).pipe(lock.withPermits(1));
    return yield* roomCredentials(
      config,
      member,
      yield* Clock.currentTimeMillis,
      board.assistantEnabled ?? true,
    ).pipe(Effect.provideService(Mac.Mac, mac));
  });

  // The meeting link alone must not open the workspace remotely: the pairing link points at a
  // private origin, so its holder also needs access to that network.
  const workspace = Effect.fn("ForgeMeeting.workspace")(function* (token: string, onHost: boolean) {
    const { config, member } = yield* authenticate(token);
    const origin = onHost ? "" : config.workspaceUrl;
    if (member.role !== "developer" || origin === undefined) return yield* forbidden;
    const { credential } = yield* auth
      .createPairingLink({
        label: `${member.name} (meeting)`,
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        ttl: Duration.minutes(5),
      })
      .pipe(Effect.mapError(unavailable));
    return { url: `${origin}/pair#${new URLSearchParams({ token: credential }).toString()}` };
  });

  // One board per invitation set. A fresh meeting for the same project starts empty.
  const storage = Effect.fn("ForgeMeeting.storage")(function* (config: MeetingConfig) {
    const key = yield* hash([config.room, config.projectId, config.agentHash].join("\0"));
    return path.join(stateDir, "forge", key + ".json");
  });
  let cached: { filePath: string; board: Board } | undefined;
  const read = Effect.fn("ForgeMeeting.read")(function* (
    config: MeetingConfig,
  ): Effect.fn.Return<Board, MeetingError> {
    const filePath = yield* storage(config);
    if (cached?.filePath === filePath) return cached.board;
    const board = yield* fs.readFileString(filePath).pipe(
      Effect.flatMap(decodeBoard),
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.succeed({ summary: "", tasks: [] })
            : Effect.fail(unavailable(cause)),
        SchemaError: (cause) => Effect.fail(unavailable(cause)),
      }),
    );
    cached = { filePath, board };
    return board;
  });
  const save = Effect.fn("ForgeMeeting.save")(function* (config: MeetingConfig, board: Board) {
    const filePath = yield* storage(config);
    const contents = yield* encodeBoard(board).pipe(Effect.mapError(unavailable));
    yield* writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provide(files),
      Effect.mapError(unavailable),
    );
    cached = { filePath, board };
  }, Effect.uninterruptible);
  const shellFor = Effect.fn("ForgeMeeting.shellFor")(function* (
    config: MeetingConfig,
    task: Request,
  ) {
    if (!task.threadId) return null;
    const shell = yield* threads.getThreadShell(task.threadId).pipe(Effect.mapError(unavailable));
    if (shell && shell.projectId !== config.projectId) return null;
    return shell;
  });
  const logs = Effect.fn("ForgeMeeting.logs")(function* (shell: OrchestrationV2ThreadShell) {
    if (!shell.latestRunId || shell.deletedAt) return [];
    const { turnItems } = yield* threads
      .getThreadRecords(shell.id, ["turnItems"], {
        runIds: [shell.latestRunId],
        turnItemTypes: ["command_execution", "file_change", "assistant_message"],
      })
      .pipe(Effect.mapError(unavailable));
    return turnItems.slice(-12).flatMap(activityFor);
  });

  const publishDemo = Effect.fn("ForgeMeeting.publishDemo")(function* (config: MeetingConfig) {
    const board = yield* read(config);
    if (!config.demoMode) return board;
    let liveTaskId = board.liveTaskId;
    const tasks = [...board.tasks];
    let changed = false;
    for (const [index, task] of tasks.entries()) {
      if (!task.autoRun || !task.threadId || task.approved || task.dismissed) continue;
      const shell = yield* shellFor(config, task);
      if (!shell?.worktreePath || requestStatus(task, shell) !== "review") continue;
      const snapshot = yield* Effect.result(site(shell.worktreePath));
      if (snapshot._tag === "Failure") continue;
      const liveIndex = tasks.findIndex((entry) => entry.id === liveTaskId);
      const live = liveIndex < 0 || index < liveIndex;
      if (live) liveTaskId = task.id;
      tasks[index] = {
        ...task,
        approved: true,
        shared: { id: yield* random.uuidV4(), snapshot: snapshot.success },
        activity: [
          ...task.activity.slice(-29),
          {
            at: yield* Clock.currentTimeMillis,
            actor: "Forge",
            kind: live ? "published" : "approved",
            detail: "",
          },
        ],
      };
      changed = true;
    }
    if (!changed) return board;
    const next = { ...board, tasks, ...(liveTaskId ? { liveTaskId } : {}) };
    yield* save(config, next);
    return next;
  }, lock.withPermits(1));

  const state = Effect.fn("ForgeMeeting.state")(function* (
    token: string,
    input: ForgeStateRequest,
    onHost = false,
  ) {
    const { config, member, session } = yield* authenticate(token);
    const now = yield* Clock.currentTimeMillis;
    session.lastSeen = now;
    session.inCall = input.inCall;
    const participants = config.members.map((person) => {
      const active = sessionFor(config, person);
      const online = active !== undefined && now - active.lastSeen < 16_000;
      return {
        identity: person.identity,
        name: person.name,
        role: person.role,
        online,
        inCall: online && active.inCall,
      };
    });
    const developer = member.role === "developer";
    const observer = !developer && config.demoMode === true;
    const board = yield* publishDemo(config);
    const liveRevision = config.demoMode
      ? board.tasks.find((task) => task.id === board.liveTaskId)?.shared?.id
      : undefined;
    const origin = onHost ? "" : config.workspaceUrl;
    const environmentId =
      developer && origin !== undefined ? yield* environment.getEnvironmentId : null;
    const tasks = yield* Effect.forEach(
      board.tasks,
      Effect.fnUntraced(function* (task): Effect.fn.Return<ForgeTask, MeetingError> {
        const shell = yield* shellFor(config, task);
        const status = requestStatus(task, shell);
        const updatedAt = Math.max(
          task.activity.at(-1)?.at ?? 0,
          shell ? DateTime.toEpochMillis(shell.updatedAt) : 0,
        );
        const view = {
          id: task.id,
          title: task.title,
          notes: task.notes,
          source: task.source,
          owner: task.owner,
          status,
          updatedAt,
          ...(task.shared ? { reviewId: task.shared.id } : {}),
        };
        if (!developer)
          return observer
            ? {
                ...view,
                observer: {
                  model: shell?.modelSelection.model ?? null,
                  activity: task.activity.slice(-20).toReversed(),
                },
              }
            : view;
        const events =
          shell && (input.taskId === task.id || status === "working") ? yield* logs(shell) : [];
        const activity = [...task.activity, ...events].toSorted((a, b) => b.at - a.at).slice(0, 20);
        return {
          ...view,
          developer: {
            instructions: task.instructions,
            threadPath:
              environmentId && shell && !shell.deletedAt
                ? `${origin}/${encodeURIComponent(environmentId)}/${encodeURIComponent(shell.id)}`
                : null,
            model: shell?.modelSelection.model ?? null,
            activity,
            canRetry: status === "attention" && canRetry(shell),
            needsResponse: !!shell?.pendingRuntimeRequest,
          },
        };
      }),
      { concurrency: 4 },
    );
    return {
      title: config.title,
      self: member.identity,
      participants,
      tasks,
      summary: board.summary,
      assistantEnabled: board.assistantEnabled ?? true,
      ...(config.demoMode ? { demoMode: true } : {}),
      ...(liveRevision ? { liveRevision } : {}),
      ...(developer || observer
        ? {
            assistantLog: (board.assistantLog ?? [])
              .slice(-100)
              .map((entry) =>
                observer && entry.kind === "error" ? { ...entry, text: "" } : entry,
              ),
          }
        : {}),
      ...(developer ? { workspace: origin !== undefined } : {}),
      ...(developer && member.model ? { model: member.model } : {}),
      ...(developer && member.providerId === "claude-david" ? { claudeSignIn: true } : {}),
    };
  });

  const preview = Effect.fn("ForgeMeeting.preview")(function* (token: string, taskId?: string) {
    const { config, member } = yield* authenticate(token);
    if (taskId === undefined) {
      if (config.demoMode) {
        const board = yield* publishDemo(config);
        const live = board.tasks.find((task) => task.id === board.liveTaskId)?.shared;
        if (live) return live.snapshot;
      }
      const project = yield* projects.getById(config.projectId).pipe(Effect.mapError(unavailable));
      if (Option.isNone(project)) return yield* new MeetingError({ reason: "preview" });
      return yield* site(project.value.workspaceRoot);
    }
    const board = yield* read(config).pipe(lock.withPermits(1));
    const task = board.tasks.find((candidate) => candidate.id === taskId);
    if (!task || task.dismissed) return yield* forbidden;
    if (task.shared) return task.shared.snapshot;
    if (member.role !== "developer") return yield* forbidden;
    const shell = yield* shellFor(config, task);
    if (!shell?.worktreePath || shell.deletedAt)
      return yield* new MeetingError({ reason: "preview" });
    const draft = yield* site(shell.worktreePath);
    return { ...draft, draftId: yield* draftId(draft) };
  });

  const start = Effect.fn("ForgeMeeting.start")(function* (
    config: MeetingConfig,
    member: Member,
    task: Request,
  ) {
    if (!member.providerId || !member.model) return yield* new MeetingError({ reason: "launch" });
    const commandId = CommandId.make(`forge:${task.id}:${task.threadId ?? "start"}`);
    const workspaceStrategy = { type: "worktree", baseRef: config.baseBranch } as const;
    const launchError = (cause: unknown) => new MeetingError({ reason: "launch", cause });
    yield* launches
      .checkWorktreeBase({ commandId, projectId: config.projectId, workspaceStrategy })
      .pipe(Effect.mapError(launchError));
    const launched = yield* launches
      .launch({
        commandId,
        projectId: config.projectId,
        title: task.title,
        titleRenamed: true,
        workspaceStrategy,
        modelSelection: { instanceId: member.providerId, model: member.model },
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        createdBy: "user",
        creationSource: "web",
        initialMessage: { text: threadMessage(task), attachments: [] },
      })
      .pipe(Effect.mapError(launchError));
    return launched.threadId;
  });

  const add = Effect.fn("ForgeMeeting.add")(function* (
    config: MeetingConfig,
    board: Board,
    actor: string,
    input: Parameters<typeof newRequest>[3],
  ) {
    if (board.tasks.length >= 50) return yield* new MeetingError({ reason: "full" });
    const owner = config.demoMode ? demoOwner(config) : undefined;
    const task = {
      ...newRequest(yield* random.uuidV4(), yield* Clock.currentTimeMillis, actor, input),
      owner: owner?.identity ?? null,
      ...(owner ? { autoRun: true } : {}),
    };
    yield* save(config, { ...board, tasks: [task, ...board.tasks] });
    if (!config.demoMode) return;
    const launched = owner ? yield* Effect.result(start(config, owner, task)) : undefined;
    const threadId = launched?._tag === "Success" ? launched.success : null;
    yield* save(config, {
      ...board,
      tasks: [
        {
          ...task,
          threadId,
          activity: [
            ...task.activity,
            {
              at: yield* Clock.currentTimeMillis,
              actor: owner?.name ?? "Forge",
              kind: threadId ? "started" : "startFailed",
              detail: threadId ? (owner?.model ?? "") : "",
            },
          ],
        },
        ...board.tasks,
      ],
    });
  });
  const agent = Effect.fn("ForgeMeeting.agent")(function* (
    token: string,
    input: ForgeAgentMessage,
  ) {
    const config = yield* readConfig().pipe(sessionLock.withPermits(1));
    if (config.room !== input.room || !matches(config.agentHash, yield* hash(token)))
      return yield* unauthorized;
    const board = yield* read(config);
    const enabled = board.assistantEnabled ?? true;
    if (input.type === "settings") return { enabled };
    if (input.type === "log") {
      if (!enabled && input.kind !== "left") return yield* forbidden;
      const entry = { at: yield* Clock.currentTimeMillis, kind: input.kind, text: input.text };
      return yield* save(config, {
        ...board,
        assistantLog: [...(board.assistantLog ?? []).slice(-199), entry],
      });
    }
    if (!enabled) return yield* forbidden;
    if (input.type === "summary") return yield* save(config, { ...board, summary: input.summary });
    return yield* add(config, board, "Forge", input);
  }, lock.withPermits(1));

  const applyAction = Effect.fn("ForgeMeeting.applyAction")(function* (
    token: string,
    input: ForgeAction,
  ) {
    const { config, member } = yield* authenticate(token);
    const board = yield* read(config);
    if (input.type === "request") return yield* add(config, board, member.name, input);
    if (member.role !== "developer" && input.type !== "approve") return yield* forbidden;
    if (input.type === "assistant")
      return yield* save(config, { ...board, assistantEnabled: input.enabled });
    if (config.demoMode) {
      if (
        input.type === "assign" ||
        input.type === "share" ||
        input.type === "approve" ||
        input.type === "reopen" ||
        (input.type === "start" && demoOwner(config)?.identity !== member.identity)
      )
        return yield* forbidden;
    }
    const task = board.tasks.find((candidate) => candidate.id === input.taskId);
    if (!task) return yield* stale;
    const shell = yield* shellFor(config, task);
    const status = requestStatus(task, shell);
    const at = yield* Clock.currentTimeMillis;
    const update = (kind: ForgeActivity["kind"], patch: Partial<Request>, detail = "") => {
      const changed = {
        ...task,
        ...patch,
        activity: [...task.activity.slice(-29), { at, actor: member.name, kind, detail }],
      };
      return save(config, {
        ...board,
        tasks: board.tasks.map((entry) => (entry.id === task.id ? changed : entry)),
      });
    };
    switch (input.type) {
      case "assign": {
        if (
          status !== "requested" &&
          status !== "working" &&
          status !== "attention" &&
          status !== "review"
        )
          return yield* stale;
        const owner = config.members.find(
          (candidate) => candidate.role === "developer" && candidate.identity === input.owner,
        );
        if (!owner && input.owner !== null) return yield* forbidden;
        return yield* update("assigned", { owner: input.owner }, owner?.name);
      }
      case "start": {
        if (task.owner && task.owner !== member.identity) return yield* stale;
        if (status !== "requested" && !(status === "attention" && canRetry(shell)))
          return yield* stale;
        const threadId = yield* start(config, member, task);
        return yield* update(
          "started",
          { owner: member.identity, threadId, ...(config.demoMode ? { autoRun: true } : {}) },
          member.model,
        );
      }
      case "dismiss":
        if (status !== "requested") return yield* stale;
        return yield* update("dismissed", { dismissed: true });
      case "restore":
        if (!task.dismissed) return yield* stale;
        return yield* update("restored", { dismissed: false });
      case "share": {
        if (status !== "review" || !shell?.worktreePath) return yield* stale;
        const snapshot = yield* site(shell.worktreePath);
        if (input.draftId !== (yield* draftId(snapshot))) return yield* stale;
        return yield* update("shared", { shared: { id: yield* random.uuidV4(), snapshot } });
      }
      case "approve":
        if (member.role !== "client") return yield* forbidden;
        if (status !== "shared" || input.reviewId !== task.shared?.id) return yield* stale;
        return yield* update("approved", { approved: true });
      case "reopen":
        if (!task.shared) return yield* stale;
        return yield* update("reopened", { approved: false, shared: null });
    }
  }, lock.withPermits(1));

  const action = Effect.fn("ForgeMeeting.action")(function* (token: string, input: ForgeAction) {
    // Checking a CLI login can be slow. Other participants can keep using the board.
    if (input.type === "start") {
      const { member } = yield* authenticate(token);
      if (member.providerId === "claude-david" && !(yield* signIn.ready(member))) {
        return yield* new MeetingError({ reason: "launch" });
      }
    }
    yield* applyAction(token, input);
  });
  return ForgeMeeting.of({ login, logout, join, state, action, agent, preview, claude, workspace });
});

export const layer = Layer.effect(ForgeMeeting, make);
