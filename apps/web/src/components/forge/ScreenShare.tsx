import { useGT } from "gt-react";
import { useEffect, useRef } from "react";

import type { useMeetingMedia } from "./useMeetingMedia";

export function ScreenShare({
  share,
}: {
  readonly share: NonNullable<ReturnType<typeof useMeetingMedia>["share"]>;
}) {
  const gt = useGT();
  const videoRef = useRef<HTMLVideoElement>(null);
  const { track, name, local } = share;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds the LiveKit track to the video element
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    track.attach(video);
    return () => void track.detach(video);
  }, [track]);

  return (
    <video
      ref={videoRef}
      autoPlay
      muted
      playsInline
      aria-label={local ? gt`Your shared screen` : gt`Screen shared by ${{ name }}`}
      className="size-full object-contain"
    />
  );
}
