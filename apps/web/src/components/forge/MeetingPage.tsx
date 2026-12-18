import type { ForgeAction, ForgeMeetingState } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowRightIcon, LockKeyholeIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { useTheme } from "~/hooks/useTheme";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ForgeWordmark } from "./ForgeMark";
import { meetingApi, meetingError, isMeetingHttpError } from "./meetingApi";
import { MeetingRoom } from "./MeetingRoom";
import { useMeetingMedia } from "./useMeetingMedia";

const SESSION_KEY = "forge:meeting";
const INVITE_KEY = "forge:pending-invite";
let entry: { invite: string; token: string } | undefined;

function readEntry() {
  if (!entry) {
    let invite = window.location.hash.slice(1);
    let token = "";
    try {
      if (invite) {
        sessionStorage.removeItem(SESSION_KEY);
        sessionStorage.setItem(INVITE_KEY, invite);
      } else {
        invite = sessionStorage.getItem(INVITE_KEY) ?? "";
      }
      if (!invite) token = sessionStorage.getItem(SESSION_KEY) ?? "";
    } catch {}
    if (invite) window.history.replaceState(window.history.state, "", window.location.pathname);
    entry = { token, invite };
  }
  return entry;
}

function remember(token: string) {
  entry = { token, invite: "" };
  try {
    sessionStorage.removeItem(INVITE_KEY);
    if (token) sessionStorage.setItem(SESSION_KEY, token);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {}
}

export function MeetingPage() {
  useTheme();
  const gt = useGT();
  const [access, setAccess] = useState(readEntry);
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening another invite in the same tab must leave the previous room
  useEffect(() => {
    const switchMeeting = () => {
      if (window.location.hash) window.location.reload();
    };
    window.addEventListener("hashchange", switchMeeting);
    return () => window.removeEventListener("hashchange", switchMeeting);
  }, []);

  function changeSession(token: string, message = "") {
    remember(token);
    setAccess({ token, invite: "" });
    setCode("");
    setError(message);
  }

  async function login() {
    if (pending) return;
    setPending(true);
    try {
      changeSession(await meetingApi.login(access.invite || code));
    } catch (cause) {
      const message = meetingError(cause, gt);
      if (isMeetingHttpError(cause) && (cause.status === 401 || cause.status === 404)) {
        changeSession("", message);
      } else {
        setError(message);
      }
    }
    setPending(false);
  }

  if (access.token) {
    return (
      <SignedInMeeting
        key={access.token}
        token={access.token}
        onExit={(message) => changeSession("", message)}
      />
    );
  }
  return (
    <main className="flex h-dvh w-full flex-col items-center justify-center overflow-auto scrollbar-gutter-both bg-muted/40 p-5 text-foreground">
      <form
        className="w-full max-w-[26rem] rounded-2xl border bg-card p-7 shadow-sm sm:p-9"
        onSubmit={(event) => {
          event.preventDefault();
          void login();
        }}
      >
        <ForgeWordmark className="text-xl" />
        <h1 className="mt-8 text-2xl font-semibold tracking-tight">
          {access.invite ? gt`You're invited` : gt`Join a meeting`}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {access.invite
            ? gt`See who's here and check your microphone before joining.`
            : gt`Paste the private link or code your host sent you.`}
        </p>
        {!access.invite && (
          <label className="mt-6 grid gap-2 text-sm font-medium">
            {gt`Meeting invite`}
            <Input
              type="password"
              size="lg"
              autoComplete="off"
              maxLength={1024}
              value={code}
              placeholder={gt`Link or invite code`}
              onChange={(event) => setCode(event.currentTarget.value)}
            />
          </label>
        )}
        {error && (
          <p role="alert" className="mt-4 text-sm text-destructive-foreground">
            {error}
          </p>
        )}
        <Button
          type="submit"
          className="mt-6 w-full"
          size="xl"
          disabled={pending || !(access.invite || code.trim())}
        >
          {pending ? gt`Opening meeting…` : gt`Continue`} <ArrowRightIcon />
        </Button>
        <p className="mt-5 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
          <LockKeyholeIcon className="size-3.5" />
          {gt`Private meeting`}
        </p>
      </form>
    </main>
  );
}

function SignedInMeeting({
  token,
  onExit,
}: {
  readonly token: string;
  readonly onExit: (message?: string) => void;
}) {
  const gt = useGT();
  const media = useMeetingMedia();
  const inCall = media.phase === "connected" || media.phase === "reconnecting";
  const [state, setState] = useState<ForgeMeetingState | null>(null);
  const [selectedId, select] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const handleError = useStableCallback((cause: unknown) => {
    if (isMeetingHttpError(cause) && (cause.status === 401 || cause.status === 404)) {
      onExit(meetingError(cause, gt));
      return;
    }
    setOffline(true);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh meeting presence, task states and the selected activity log without overlapping requests
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    const interval = inCall ? 2500 : 4000;
    async function read() {
      try {
        const next = await meetingApi.state(
          token,
          { inCall, ...(selectedId ? { taskId: selectedId } : {}) },
          signal,
        );
        if (signal.aborted) return;
        setOffline(false);
        setState(next);
      } catch (cause) {
        if (!signal.aborted) handleError(cause);
      }
      if (!signal.aborted) timer = window.setTimeout(read, interval);
    }
    if (busy) timer = window.setTimeout(read, interval);
    else void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [token, inCall, selectedId, busy, handleError]);

  async function action(input: ForgeAction) {
    if (busy) return false;
    setBusy(true);
    setError("");
    let completed = false;
    try {
      await meetingApi.action(token, input);
      completed = true;
    } catch (cause) {
      setError(meetingError(cause, gt));
    }
    setBusy(false);
    return completed;
  }

  function signOut() {
    media.leave();
    void meetingApi.logout(token).catch(() => undefined);
    onExit();
  }

  return (
    <main className="flex h-dvh min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background text-foreground">
      {(error || offline) && (
        <div
          className="flex shrink-0 items-center justify-center gap-2 bg-warning-surface px-3 py-2 text-sm text-warning-foreground"
          role="alert"
        >
          {offline ? gt`Reconnecting to the meeting workspace…` : error}
          {offline ? (
            <Button variant="outline" size="sm" onClick={signOut}>{gt`Sign out`}</Button>
          ) : (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Dismiss`}
              onClick={() => setError("")}
            >
              <XIcon />
            </Button>
          )}
        </div>
      )}
      {state ? (
        <MeetingRoom
          token={token}
          state={state}
          media={media}
          inCall={inCall}
          busy={busy || offline}
          selected={state.tasks.find((task) => task.id === selectedId) ?? null}
          onSelect={select}
          onAction={action}
          onSignOut={signOut}
        />
      ) : (
        <div
          role="status"
          className="m-auto flex flex-col items-center gap-4 text-sm text-muted-foreground"
        >
          <ForgeWordmark className="text-xl text-foreground" />
          {gt`Opening meeting…`}
        </div>
      )}
    </main>
  );
}
