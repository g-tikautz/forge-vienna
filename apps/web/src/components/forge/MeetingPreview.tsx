import type { ForgePreview } from "@t3tools/contracts";
import DOMPurify from "dompurify";
import { useGT } from "gt-react";
import { RotateCwIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "../ui/button";
import { meetingApi } from "./meetingApi";

export function previewDocument({ html, css }: ForgePreview) {
  const page = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      "form",
      "input",
      "select",
      "textarea",
      "meta",
      "base",
      "link",
      "object",
      "embed",
      "iframe",
      "audio",
      "video",
      "source",
    ],
    FORBID_ATTR: [
      "target",
      "srcset",
      "ping",
      "action",
      "formaction",
      "download",
      "autofocus",
      "contenteditable",
    ],
    ALLOWED_URI_REGEXP: /^#[\w-]*$/,
  });
  // The host never serves worktree paths. Keep even CSS and images inside the snapshot.
  const policy =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css.replaceAll("<", "\\3c ")}</style><body>${page}</body>`;
}

export function MeetingPreview({
  token,
  taskId,
  title,
  children,
}: {
  readonly token: string;
  readonly taskId: string | null;
  readonly title: string;
  readonly children: (draftId: string | undefined) => ReactNode;
}) {
  const gt = useGT();
  const [snapshot, setSnapshot] = useState<
    | {
        document: string;
        draftId: string | undefined;
      }
    | "failed"
    | null
  >(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load only the visible site's snapshot and drop late results on a task switch
  useEffect(() => {
    if (snapshot !== null) return;
    const controller = new AbortController();
    const { signal } = controller;
    void meetingApi
      .preview(token, taskId, signal)
      .then((result) => {
        if (!signal.aborted)
          setSnapshot({ document: previewDocument(result), draftId: result.draftId });
      })
      .catch(() => {
        if (!signal.aborted) setSnapshot("failed");
      });
    return () => controller.abort();
  }, [token, taskId, snapshot]);

  if (!snapshot || snapshot === "failed") {
    return (
      <div
        role="status"
        className="flex h-full flex-col items-center justify-center gap-3 p-5 text-center text-sm text-muted-foreground"
      >
        {snapshot === null ? (
          gt`Loading preview…`
        ) : (
          <>
            {gt`This preview isn't available yet.`}
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setSnapshot(null);
              }}
            >
              <RotateCwIcon />
              {gt`Try again`}
            </Button>
          </>
        )}
      </div>
    );
  }
  return (
    <>
      <iframe
        title={title}
        className="min-h-0 w-full flex-1 bg-white"
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={snapshot.document}
      />
      {children(snapshot.draftId)}
    </>
  );
}
