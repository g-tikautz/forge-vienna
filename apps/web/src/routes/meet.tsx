import { createFileRoute } from "@tanstack/react-router";

import { MeetingPage } from "../components/forge/MeetingPage";

export const Route = createFileRoute("/meet")({
  component: MeetingPage,
});
