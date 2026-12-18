import type { ForgePreview } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { MeetingError } from "./meeting.ts";

const MAX_FILE_BYTES = 128 * 1024;

// This demo shares exactly two static site files. Never expose a worktree URL or serve siblings.
export const readPreview = Effect.fn("ForgeMeeting.readPreview")(function* (
  root: string,
): Effect.fn.Return<ForgePreview, MeetingError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const read = Effect.fn("ForgeMeeting.readPreviewFile")(function* (name: string) {
    const filePath = path.join(root, name);
    if ((yield* fs.lstat(filePath)).type !== "File")
      return yield* new MeetingError({ reason: "preview" });
    const file = yield* fs.open(filePath, { flag: "r", noFollow: true });
    const info = yield* file.stat;
    const size = ByteSize.toBigInt(info.size);
    if (info.type !== "File" || size > MAX_FILE_BYTES || Option.getOrNull(info.nlink) !== 1n) {
      return yield* new MeetingError({ reason: "preview" });
    }
    const bytes = new Uint8Array(Number(size));
    let offset = 0;
    while (offset < bytes.length) {
      const length = yield* file.read(bytes.subarray(offset));
      if (length === 0) return yield* new MeetingError({ reason: "preview" });
      offset += length;
    }
    return new TextDecoder().decode(bytes);
  });
  return yield* Effect.gen(function* () {
    if ((yield* fs.lstat(root)).type !== "Directory")
      return yield* new MeetingError({ reason: "preview" });
    return { html: yield* read("index.html"), css: yield* read("styles.css") };
  }).pipe(
    Effect.scoped,
    Effect.catchTags({
      PlatformError: (cause) => Effect.fail(new MeetingError({ reason: "preview", cause })),
    }),
  );
});
