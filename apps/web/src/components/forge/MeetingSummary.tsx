import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react";

import { useQuietThreadProjection } from "~/state/entities";
import { parseMeetingRequest } from "./clientView.logic";

/** The meeting's summary is the notes of every task it produced, in the order they came up. */
export function MeetingSummary({
  threads,
}: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
}) {
  const gt = useGT();
  if (threads.length === 0) return null;
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card p-5 text-card-foreground">
      <h2 className="text-sm font-semibold">{gt`Meeting summary`}</h2>
      <ol className="flex flex-col gap-3">
        {threads.toReversed().map((shell) => (
          <TaskNotes key={shell.id} shell={shell} />
        ))}
      </ol>
    </section>
  );
}

function TaskNotes({ shell }: { readonly shell: EnvironmentThreadShell }) {
  const thread = useQuietThreadProjection({
    environmentId: shell.environmentId,
    threadId: shell.id,
  });
  const request =
    thread?.projection.messages
      .filter((message) => message.role === "user")
      .map((message) => parseMeetingRequest(message.text))
      .find((parsed) => parsed !== null) ?? null;
  if (request === null) return null;
  return (
    <li className="flex flex-col gap-1">
      <span className="text-sm font-medium">{request.task || shell.title}</span>
      {request.summary.length > 0 ? (
        <ul className="flex list-disc flex-col gap-0.5 pl-5 text-sm text-muted-foreground">
          {request.summary.map((bullet) => (
            <li key={bullet}>{bullet}</li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
