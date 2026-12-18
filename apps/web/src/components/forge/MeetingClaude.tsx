import { type ForgeClaudeAction, ForgeClaudeState } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { CheckIcon, ExternalLinkIcon, TriangleAlertIcon } from "lucide-react";
import { type SubmitEvent, useEffect, useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { isMeetingHttpError, meetingPost } from "./meetingApi";

const PROGRESS_POLL_MS = 1_500;
const IDLE_POLL_MS = 15_000;
const SIGN_IN_HOSTS = /(?:^|\.)(?:claude\.ai|claude\.com|anthropic\.com)$/u;

const decodeState = Schema.decodeUnknownSync(ForgeClaudeState);

function signInUrl(value: string | undefined) {
  const url = value === undefined ? null : URL.parse(value);
  return url?.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    SIGN_IN_HOSTS.test(url.hostname)
    ? url.href
    : undefined;
}

async function requestClaude(
  token: string,
  action: ForgeClaudeAction,
  signal?: AbortSignal,
): Promise<ForgeClaudeState> {
  const { status, url } = decodeState(await meetingPost("claude", token, action, signal));
  if (status !== "code") return { status };
  const safeUrl = signInUrl(url);
  return safeUrl ? { status, url: safeUrl } : { status: "failed" };
}

/** Other failures, such as a dropped connection or a busy host, can pass without the user. */
const isFinal = (cause: unknown) => isMeetingHttpError(cause) && cause.status < 500;

export function MeetingClaude({
  token,
  sharing,
  onReady,
}: {
  readonly token: string;
  readonly sharing: boolean;
  readonly onReady: (ready: boolean) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<ForgeClaudeState | null>(null);
  const [checking, setChecking] = useState(true);
  const [pending, setPending] = useState<ForgeClaudeAction["type"] | null>(null);
  const [failure, setFailure] = useState<ForgeClaudeAction["type"] | null>(null);
  const [code, setCode] = useState("");

  const status = state?.status;
  const working = status === "starting" || status === "verifying";
  // A code link expires on the host, so an open dialog keeps checking it.
  const polling = status === "verifying" || (open && (status === "starting" || status === "code"));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the host's sign-in on mount and while one is in progress, and stops while an action runs
  useEffect(() => {
    if (pending || !(checking || polling)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const interval = working ? PROGRESS_POLL_MS : IDLE_POLL_MS;
    let timer = window.setTimeout(read, checking ? 0 : interval);
    function read() {
      requestClaude(token, { type: "status" }, signal).then(
        (next) => {
          if (signal.aborted) return;
          setState(next);
          onReady(next.status === "signedIn");
          setChecking(false);
          setFailure((current) => (current === "status" ? null : current));
          timer = window.setTimeout(read, interval);
        },
        (cause: unknown) => {
          if (signal.aborted) return;
          setFailure((current) => current ?? "status");
          if (isFinal(cause)) {
            setState(null);
            setChecking(false);
          } else {
            timer = window.setTimeout(read, IDLE_POLL_MS);
          }
        },
      );
    }
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [token, onReady, pending, checking, polling, working]);

  function act(action: ForgeClaudeAction) {
    if (pending) return;
    setPending(action.type);
    setFailure(null);
    setCode("");
    requestClaude(token, action).then(
      (next) => {
        setState(next);
        onReady(next.status === "signedIn");
        setChecking(false);
        setPending(null);
      },
      () => {
        // The host may have acted before the request failed, so read where it stands.
        setFailure(action.type);
        setChecking(true);
        setPending(null);
      },
    );
  }

  function changeOpen(next: boolean) {
    setOpen(next);
    setCode("");
    if (next && status !== "signedIn" && !pending) {
      setFailure(null);
      setChecking(true);
    }
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = code.trim();
    if (value) act({ type: "complete", code: value });
  }

  if (status === "signedIn" && !open) {
    return (
      <Badge variant="success" size="lg">
        <CheckIcon aria-hidden />
        {gt`Claude connected`}
      </Badge>
    );
  }

  const validCode = /^\S+$/.test(code.trim());
  const canCancel = working || status === "code";
  const failureText =
    failure === "status"
      ? gt`Couldn't check your Claude connection. Try again, or ask the host for help.`
      : failure === "start"
        ? gt`Couldn't start Claude sign-in. Try again, or ask the host for help.`
        : failure === "complete"
          ? gt`Couldn't send the code. Copy it again, or start a new sign-in.`
          : failure === "cancel"
            ? gt`Couldn't cancel the sign-in. Try again.`
            : status === "failed"
              ? gt`Claude sign-in didn't finish. Start again to get a new code.`
              : null;

  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        // Using the call controls or the claude.ai tab must not close a half-finished sign-in.
        if (!next && (details.reason === "outside-press" || details.reason === "focus-out")) {
          details.cancel();
          return;
        }
        changeOpen(next);
      }}
    >
      <PopoverTrigger render={<Button size="sm" variant="outline" />}>
        {status === "signedIn" ? gt`Claude connected` : gt`Connect Claude`}
      </PopoverTrigger>
      <PopoverPopup align="end" width="md">
        <div className="grid gap-3 text-sm">
          <PopoverTitle>
            {status === "signedIn" ? gt`Claude connected` : gt`Connect your Claude account`}
          </PopoverTitle>

          {status !== "signedIn" && (
            <p className="text-muted-foreground">
              {gt`Sign in with your own Claude account. You stay in the call. The connection is saved in your private profile on the shared Forge host.`}
            </p>
          )}

          <div role="status" className="empty:hidden">
            {status === "signedIn" ? (
              gt`Your tasks now run with your Claude account.`
            ) : working || pending || (checking && !state && !failure) ? (
              <span className="flex items-center gap-2 text-muted-foreground">
                <Spinner aria-hidden role={undefined} aria-label={undefined} size="sm" />
                {pending === "cancel"
                  ? gt`Canceling sign-in…`
                  : pending === "complete" || status === "verifying"
                    ? gt`Checking your code…`
                    : pending === "start" || status === "starting"
                      ? gt`Getting your sign-in link…`
                      : gt`Checking your connection…`}
              </span>
            ) : null}
          </div>

          {failureText && !pending && !working && (
            <p role="alert" className="text-destructive-foreground">
              {failureText}
            </p>
          )}

          {status !== "signedIn" && (sharing || status === "code") && (
            <p className="flex gap-2 rounded-md bg-warning-surface p-2 text-warning-foreground">
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              {gt`Stop sharing your screen before you open Claude or enter the code.`}
            </p>
          )}
          {status === "code" && !sharing && (
            <form className="grid gap-3" onSubmit={submit}>
              <Button
                variant="outline"
                render={
                  <a
                    href={state?.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                  />
                }
              >
                {gt`Open Claude sign-in`}
                <ExternalLinkIcon aria-hidden />
              </Button>
              <label className="grid gap-1.5 font-medium">
                {gt`One-time code from Claude`}
                <Input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={4096}
                  value={code}
                  disabled={pending !== null}
                  onChange={(event) => setCode(event.currentTarget.value)}
                />
              </label>
              <Button type="submit" disabled={pending !== null || !validCode}>
                {gt({ context: "button, finishes signing in to Claude" })`Connect`}
              </Button>
            </form>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            {canCancel && (
              <Button
                size="sm"
                variant="ghost"
                disabled={pending !== null}
                onClick={() => act({ type: "cancel" })}
              >
                {gt`Cancel sign-in`}
              </Button>
            )}
            <PopoverClose render={<Button size="sm" variant="ghost" />}>
              {status === "signedIn"
                ? gt({ context: "button, closes the dialog" })`Done`
                : gt({ context: "button, closes the dialog" })`Close`}
            </PopoverClose>
            {(status === "signedOut" || status === "failed") && (
              <Button
                size="sm"
                disabled={sharing || pending !== null}
                onClick={() => act({ type: "start" })}
              >
                {status === "failed" ? gt`Start again` : gt`Start sign-in`}
              </Button>
            )}
            {!state && failure && (
              <Button
                size="sm"
                disabled={pending !== null}
                onClick={() => {
                  setFailure(null);
                  setChecking(false);
                  act({ type: "status" });
                }}
              >
                {gt`Try again`}
              </Button>
            )}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
