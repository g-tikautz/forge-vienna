import { createFileRoute, redirect } from "@tanstack/react-router";

import { ClientView } from "../components/forge/ClientView";
import type { ClientViewSearch } from "../components/forge/clientView.logic";

const optionalString = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

export const Route = createFileRoute("/client")({
  beforeLoad: ({ context }) => {
    const { authGateState } = context;
    if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  validateSearch: (raw: Record<string, unknown>): ClientViewSearch => ({
    project: optionalString(raw.project),
    thread: optionalString(raw.thread),
    preview: optionalString(raw.preview),
    tasks: optionalString(raw.tasks),
    livekit: optionalString(raw.livekit),
    meeting: optionalString(raw.meeting),
  }),
  component: ClientRouteView,
});

function ClientRouteView() {
  const search = Route.useSearch();
  return <ClientView search={search} />;
}
