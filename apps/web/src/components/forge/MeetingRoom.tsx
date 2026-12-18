import type { ForgeTask } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  BotIcon,
  CodeXmlIcon,
  ExternalLinkIcon,
  EyeIcon,
  ListChecksIcon,
  LogOutIcon,
  PanelRightIcon,
} from "lucide-react";
import { useState } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { ForgeWordmark } from "./ForgeMark";
import { meetingApi } from "./meetingApi";
import { MeetingClaude } from "./MeetingClaude";
import { MeetingConsole } from "./MeetingConsole";
import { MeetingLobby } from "./MeetingLobby";
import {
  Avatar,
  CallControls,
  MediaNotice,
  MeetingAssistant,
  MeetingPeople,
  type MeetingMedia,
} from "./MeetingPanel";
import { MeetingStage } from "./MeetingStage";
import { MeetingTasks, type TaskActions } from "./MeetingTasks";

interface RoomProps extends TaskActions {
  readonly token: string;
  readonly media: MeetingMedia;
  readonly inCall: boolean;
  readonly onSignOut: () => void;
}

export function MeetingRoom(props: RoomProps) {
  const gt = useGT();
  const { media, inCall, token, onSignOut, onSelect, onAction } = props;
  const self = props.state.participants.find((person) => person.identity === props.state.self);
  const member = self?.role === "developer";
  const canObserve = self?.role === "client" && props.state.demoMode === true;
  const [choice, setView] = useState<"client" | "developer" | "threads">(
    member ? "developer" : "client",
  );
  const view = member || canObserve ? choice : "client";
  const [workspaceFailed, setWorkspaceFailed] = useState(false);
  const technical = view !== "client";
  const developer = member && technical;
  const viewing = member && !technical;
  const observing = canObserve && technical;
  const state = !technical
    ? {
        ...props.state,
        tasks: props.state.tasks.map(({ developer: _, observer: _observer, ...task }) => task),
      }
    : props.state;
  const busy = props.busy || viewing;
  const selected = state.tasks.find((task) => task.id === props.selected?.id) ?? null;
  const wide = useMediaQuery({ min: 960 });
  const [sidebar, setSidebar] = useState<boolean | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [hiddenTrack, hideTrack] = useState<NonNullable<MeetingMedia["share"]>["track"] | null>(
    null,
  );
  const [claudeReady, setClaudeReady] = useState(false);
  const [reviewing, setReviewing] = useState(false);

  const preview =
    state.tasks.find(
      (task) => task.id === previewId && (task.reviewId || (developer && task.status === "review")),
    ) ?? null;
  const hasPanel = sidebar ?? (view === "developer" && wide);
  const callOnly = !member && !technical && !inCall && !reviewing;
  const count = state.tasks.filter((task) => task.status !== "dismissed").length;
  const showingScreen = !!media.share && hiddenTrack !== media.share.track;
  const showStage = view !== "threads" && (!technical || !!preview || showingScreen);
  const pending =
    !technical &&
    !state.demoMode &&
    state.tasks.find(
      (task) => task.status === "shared" && (showingScreen || task.id !== preview?.id),
    );
  const label = technical ? gt`Tasks` : gt`Requests`;

  function seePreview(task: ForgeTask) {
    setPreviewId(task.id);
    hideTrack(media.share?.track ?? null);
    if (!wide || !developer) setSidebar(false);
  }

  function showPanel(open: boolean) {
    setSidebar(open);
    if (!open) onSelect(null);
  }

  function switchView(next: typeof view) {
    setView(next);
    setPreviewId(null);
    setSidebar(null);
    onSelect(null);
  }

  async function openWorkspace() {
    setWorkspaceFailed(false);
    // Browsers only allow a new tab during the click, before the link is ready.
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    try {
      const url = await meetingApi.workspace(token);
      if (tab) tab.location.replace(new URL(url, window.location.origin).href);
      else window.location.assign(url);
    } catch {
      tab?.close();
      setWorkspaceFailed(true);
    }
  }

  const panelButton = (
    <Button
      size="lg"
      variant={hasPanel ? "secondary" : "outline"}
      aria-label={label}
      aria-pressed={hasPanel}
      onClick={() => showPanel(!hasPanel)}
    >
      {technical ? <PanelRightIcon /> : <ListChecksIcon />}
      <span className="hidden sm:inline">{label}</span>
      {count > 0 && <span className="text-xs tabular-nums">{count}</span>}
    </Button>
  );

  return (
    <>
      <header className="flex min-h-14 shrink-0 items-center gap-3 border-b bg-card px-4 sm:px-6">
        <ForgeWordmark className="text-base" />
        <span className="hidden h-4 w-px bg-border sm:block" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{state.title}</span>
        {(member || canObserve) && (
          <ToggleGroup
            aria-label={gt`View`}
            value={[view]}
            onValueChange={([next]) => {
              if (next === "client" || next === "developer" || next === "threads") switchView(next);
            }}
          >
            <ToggleGroupItem value="developer" aria-label={gt`Developer view`}>
              <CodeXmlIcon />
              <span className="hidden md:inline">{gt`Developer view`}</span>
            </ToggleGroupItem>
            <ToggleGroupItem value="client" aria-label={gt`Client view`}>
              <EyeIcon />
              <span className="hidden md:inline">{gt`Client view`}</span>
            </ToggleGroupItem>
            <ToggleGroupItem value="threads" aria-label={gt`Threads`}>
              <ListChecksIcon />
              <span className="hidden lg:inline">{gt`Threads`}</span>
            </ToggleGroupItem>
          </ToggleGroup>
        )}
        {developer && state.workspace && (
          <Button
            variant="outline"
            size="sm"
            aria-label={gt`Open workspace`}
            onClick={() => void openWorkspace()}
          >
            <ExternalLinkIcon />
            <span className="hidden md:inline">{gt`Open workspace`}</span>
          </Button>
        )}
        {developer && state.assistantEnabled !== undefined && (
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={state.assistantEnabled ? gt`Disable Forge AI` : gt`Enable Forge AI`}
            title={state.assistantEnabled ? gt`Disable Forge AI` : gt`Enable Forge AI`}
            aria-pressed={state.assistantEnabled}
            disabled={busy}
            onClick={() => void onAction({ type: "assistant", enabled: !state.assistantEnabled })}
          >
            <BotIcon className={cn(!state.assistantEnabled && "opacity-45")} />
          </Button>
        )}
        {member && state.claudeSignIn && (
          <MeetingClaude token={token} sharing={media.sharing} onReady={setClaudeReady} />
        )}
        {!state.claudeSignIn && developer && state.model && (
          <span className="hidden sm:inline-flex">
            <Badge variant="outline">{state.model}</Badge>
          </span>
        )}
        {self && (
          <div className="flex items-center gap-2 text-sm">
            <Avatar name={self.name} identity={self.identity} />
            <span className="hidden max-w-36 truncate sm:inline">{self.name}</span>
            {self.role === "client" && <Badge variant="outline">{gt`Client`}</Badge>}
          </div>
        )}
        {!inCall && (
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label={gt`Sign out`}
            title={gt`Sign out`}
            onClick={onSignOut}
          >
            <LogOutIcon />
          </Button>
        )}
      </header>
      <MediaNotice media={media} />
      {workspaceFailed && (
        <p
          role="alert"
          className="bg-warning-surface px-4 py-2 text-center text-sm text-warning-foreground"
        >
          {gt`Couldn't open the workspace. Try again.`}
        </p>
      )}
      {viewing && (
        <p className="border-b bg-info/8 px-4 py-2 text-center text-sm text-info-foreground">
          {state.demoMode
            ? gt`This is what the client sees. Completed changes go live automatically.`
            : gt`This is what the client sees. Only the client can approve changes.`}
        </p>
      )}
      {observing && (
        <p className="border-b bg-info/8 px-4 py-2 text-center text-sm text-info-foreground">
          {gt`Read-only demo view. You're still signed in as the client.`}
        </p>
      )}
      {inCall ? (
        <div className="flex min-h-14 shrink-0 items-center gap-4 border-b px-3 sm:px-5">
          <span className="hidden shrink-0 items-center gap-1.5 text-xs font-medium text-success-foreground sm:inline-flex">
            <span className="size-2 rounded-full bg-success" />
            {gt`In the meeting`}
          </span>
          <MeetingPeople
            media={media}
            showingScreen={showingScreen && (wide || !hasPanel)}
            onScreen={() => {
              hideTrack(null);
              if (!wide) showPanel(false);
            }}
          />
          <div className="ms-auto shrink-0 border-s ps-3">
            <MeetingAssistant agent={media.agent} enabled={state.assistantEnabled} />
          </div>
        </div>
      ) : !member && reviewing && !technical ? (
        <div className="flex min-h-14 shrink-0 items-center justify-between border-b px-4">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setReviewing(false);
              setPreviewId(null);
              showPanel(false);
            }}
          >
            <ArrowLeftIcon />
            {gt`Back to meeting`}
          </Button>
          {panelButton}
        </div>
      ) : (
        <MeetingLobby
          state={state}
          token={token}
          developer={member}
          compact={technical}
          media={media}
          onRequests={() => {
            setReviewing(true);
            showPanel(true);
          }}
        />
      )}
      {!callOnly && (
        <>
          <div className="relative flex min-h-0 flex-1 bg-muted/40">
            {(!hasPanel || wide) && (
              <div className="flex min-w-0 flex-1 flex-col gap-3 p-2 sm:p-4">
                {pending && !hasPanel && (
                  <div className="flex shrink-0 items-center justify-between gap-3 rounded-lg border bg-card px-3 py-2">
                    <span className="truncate text-sm font-medium">{pending.title}</span>
                    <Button
                      size="sm"
                      onClick={() => seePreview(pending)}
                    >{gt`Review change`}</Button>
                  </div>
                )}
                {showStage && (
                  <MeetingStage
                    token={token}
                    developer={developer}
                    preview={preview}
                    share={media.share}
                    showScreen={showingScreen}
                    onScreen={() => hideTrack(null)}
                    onSite={() => {
                      setPreviewId(null);
                      hideTrack(media.share?.track ?? null);
                    }}
                    busy={busy}
                    onAction={onAction}
                    closeLabel={developer ? gt`Back to log` : undefined}
                    liveRevision={state.liveRevision}
                  />
                )}
                {technical && (!showStage || (showingScreen && wide)) && (
                  <MeetingConsole
                    state={state}
                    agent={media.agent}
                    inCall={inCall}
                    threadsOnly={view === "threads"}
                    onSelect={(id) => {
                      setSidebar(true);
                      onSelect(id);
                    }}
                  />
                )}
              </div>
            )}
            {hasPanel && (
              <div
                className={cn(
                  "min-h-0 min-w-0",
                  wide ? "w-[23rem] shrink-0 border-s xl:w-[25rem]" : "w-full",
                )}
              >
                <MeetingTasks
                  state={state}
                  selected={selected}
                  busy={busy}
                  onSelect={onSelect}
                  onAction={onAction}
                  developer={developer}
                  readOnly={viewing || observing}
                  canStart={!state.claudeSignIn || claudeReady}
                  onClose={() => showPanel(false)}
                  onPreview={seePreview}
                />
              </div>
            )}
          </div>
          {inCall ? (
            <footer
              style={{ paddingBottom: "max(var(--spacing) * 3, env(safe-area-inset-bottom))" }}
              className="flex shrink-0 items-center justify-center gap-2 border-t bg-card px-2 py-3 sm:gap-4"
            >
              <CallControls media={media} />
              <span className="hidden h-5 w-px bg-border sm:block" />
              {panelButton}
            </footer>
          ) : (
            member &&
            !hasPanel && <div className="flex shrink-0 justify-end border-t p-2">{panelButton}</div>
          )}
        </>
      )}
    </>
  );
}
