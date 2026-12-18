import type { ForgeTask } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, GlobeIcon, MonitorIcon, RotateCwIcon, SendIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import type { MeetingMedia } from "./MeetingPanel";
import { MeetingPreview } from "./MeetingPreview";
import { TaskBadge, type TaskActions } from "./MeetingTasks";
import { ScreenShare } from "./ScreenShare";

interface StageProps extends Pick<TaskActions, "busy" | "onAction"> {
  readonly token: string;
  readonly developer: boolean;
  readonly preview: ForgeTask | null;
  readonly share: MeetingMedia["share"];
  readonly onSite: () => void;
  readonly onScreen: () => void;
  readonly showScreen: boolean;
  readonly liveRevision?: string | undefined;
  /** Names the way back when the stage covers something other than the site. */
  readonly closeLabel?: string | undefined;
}

export function MeetingStage({
  token,
  developer,
  preview,
  share,
  showScreen,
  onSite,
  onScreen,
  busy,
  liveRevision,
  onAction,
  closeLabel,
}: StageProps) {
  const gt = useGT();
  const [revision, refresh] = useState(0);
  const title = preview?.title ?? gt`Current site`;
  const screen = share?.local
    ? gt`Your shared screen`
    : gt`Screen shared by ${{ name: share?.name ?? "" }}`;
  const showShare = showScreen && share;
  const approve = !developer && preview?.status === "shared" && preview.reviewId;
  const canShare = developer && preview?.status === "review";

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-xs">
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b px-3 text-xs">
        {showShare ? (
          <MonitorIcon className="size-4 shrink-0" />
        ) : (
          <GlobeIcon className="size-4 shrink-0 text-muted-foreground" />
        )}
        <h2 className="min-w-0 flex-1 truncate font-medium">{showShare ? screen : title}</h2>
        {!showShare && preview && (
          <span className="hidden sm:inline-flex">
            <TaskBadge developer={developer} task={preview} />
          </span>
        )}
        {share && !showShare && (
          <Button size="sm" variant="outline" aria-label={screen} onClick={onScreen}>
            <MonitorIcon />
            {gt`Shared screen`}
          </Button>
        )}
        {!showShare && (!preview || canShare) && (
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt`Refresh preview`}
            onClick={() => refresh((n) => n + 1)}
          >
            <RotateCwIcon />
          </Button>
        )}
        {(showShare || preview) && (
          <Button size="sm" variant="outline" onClick={onSite}>
            {closeLabel ?? gt`Current site`}
          </Button>
        )}
      </div>
      {showShare ? (
        <div className="min-h-0 flex-1 bg-black">
          <ScreenShare share={share} />
        </div>
      ) : (
        <MeetingPreview
          token={token}
          taskId={preview?.id ?? null}
          title={title}
          key={`${preview?.id ?? ""}/${preview?.reviewId ?? liveRevision ?? ""}/${revision}`}
        >
          {(draftId) =>
            preview &&
            (approve || (canShare && draftId)) && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3">
                <p className="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">
                  {canShare
                    ? gt`Only the team can see this draft.`
                    : gt`Approval signs off this preview. Your live site stays unchanged.`}
                </p>
                {canShare && draftId ? (
                  <Button
                    disabled={busy}
                    onClick={() => void onAction({ type: "share", taskId: preview.id, draftId })}
                  >
                    <SendIcon />
                    {gt`Share with client`}
                  </Button>
                ) : (
                  approve && (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void onAction({ type: "approve", taskId: preview.id, reviewId: approve })
                      }
                    >
                      <CheckIcon />
                      {gt`Approve preview`}
                    </Button>
                  )
                )}
              </div>
            )
          }
        </MeetingPreview>
      )}
    </section>
  );
}
