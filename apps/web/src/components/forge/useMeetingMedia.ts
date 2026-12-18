import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import {
  IDLE_MEETING,
  MeetingSession,
  sameMeetingView,
  type MeetingCredentials,
  type MeetingFailure,
} from "./meetingMedia";

function failureText(
  failure: MeetingFailure,
  gt: ReturnType<typeof useGT>,
  resolve: ReturnType<typeof useMessages>,
): string {
  switch (failure.kind) {
    case "credentials":
      return (
        errorDisplayMessage(failure.cause, resolve) ??
        gt`Couldn't get access to the meeting. Try again.`
      );
    case "unreachable":
      return gt`Couldn't connect to the meeting. Check your connection and try again.`;
    case "notAllowed":
      return gt`The meeting didn't accept your access. Try joining again.`;
    case "connectionLost":
      return gt`The connection to the meeting was lost. Join again to continue.`;
    case "duplicate":
      return gt`You joined this meeting from another window.`;
    case "removed":
      return gt`You were removed from the meeting.`;
    case "ended":
      return gt`The meeting has ended.`;
    case "micDenied":
      return gt`Your microphone is blocked. Allow it in your browser, then unmute.`;
    case "micMissing":
      return gt`No microphone found. Connect one, then unmute.`;
    case "micBusy":
      return gt`Another app is using your microphone. Close it, then unmute.`;
    case "micFailed":
      return gt`Couldn't switch your microphone. Try again.`;
    case "shareUnsupported":
      return gt`This browser can't share your screen.`;
    case "shareBlocked":
      return gt`Your system blocks screen recording for this browser. Allow it in your system settings.`;
    case "shareFailed":
      return gt`Couldn't change screen sharing. Try again.`;
  }
}

export function useMeetingMedia() {
  const gt = useGT();
  const resolve = useMessages();
  const sessionRef = useRef<MeetingSession | null>(null);
  const [view, setView] = useState(IDLE_MEETING);
  const [presenter, selectPresenter] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaves the LiveKit room when the view unmounts
  useEffect(
    () => () => {
      sessionRef.current?.close();
      sessionRef.current = null;
    },
    [],
  );

  async function join(credentials: () => Promise<MeetingCredentials>, enableMic: boolean) {
    if (sessionRef.current) return;
    selectPresenter(null);
    const session = new MeetingSession((next) => {
      if (sessionRef.current !== session) return;
      if (next.phase === "idle" || next.phase === "error") sessionRef.current = null;
      setView((previous) => (sameMeetingView(previous, next) ? previous : next));
    });
    sessionRef.current = session;
    await session.join(credentials, enableMic);
  }

  function leave() {
    sessionRef.current?.close();
    sessionRef.current = null;
    setView(IDLE_MEETING);
  }

  async function toggleMic() {
    await sessionRef.current?.toggleMic();
  }

  async function toggleShare() {
    await sessionRef.current?.toggleShare();
  }

  async function enableAudio() {
    await sessionRef.current?.enableAudio();
  }

  const { failure, ...media } = view;
  const share =
    media.shares.find((item) => item.identity === presenter) ??
    media.shares.find((item) => !item.local) ??
    media.shares[0] ??
    null;
  return {
    ...media,
    share,
    selectPresenter,
    error: failure ? failureText(failure, gt, resolve) : null,
    join,
    leave,
    toggleMic,
    toggleShare,
    enableAudio,
  };
}
