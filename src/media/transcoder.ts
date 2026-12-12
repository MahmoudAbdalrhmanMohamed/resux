import { accessSync, constants, existsSync } from "node:fs";
import path from "node:path";

// A video with a `qualities` list is served through /__resux/video, which is a real ffmpeg transcode. With no ffmpeg the
// endpoint answers 501 for every quality and the element never loads, which looks like a broken video rather than a
// missing tool. The build says so instead, so this has to answer "is there a transcoder on this machine" without running
// one: an explicit path, or a PATH scan that finds an executable. Never a bare `ffmpeg` spawn, which is a PATH lookup
// with a different spelling on Windows.
let cached: { binary: string | null } | null = null;

export function findTranscoderBinary(): string | null {
  if (cached) {
    return cached.binary;
  }
  const explicit = process.env.RESUX_FFMPEG_PATH?.trim() || process.env.FFMPEG_PATH?.trim();
  if (explicit && existsSync(explicit)) {
    cached = { binary: explicit };
    return explicit;
  }
  const names = process.platform === "win32" ? ["ffmpeg.exe", "ffmpeg.cmd", "ffmpeg.bat"] : ["ffmpeg"];
  const directories = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const directory of directories) {
    for (const name of names) {
      const candidate = path.join(directory, name);
      if (!existsSync(candidate)) {
        continue;
      }
      if (process.platform !== "win32") {
        try {
          accessSync(candidate, constants.X_OK);
        } catch {
          continue;
        }
      }
      cached = { binary: candidate };
      return candidate;
    }
  }
  cached = { binary: null };
  return null;
}

/** Drops the memoised answer. Tests call it when they change PATH. */
export function resetTranscoderCache(): void {
  cached = null;
}
