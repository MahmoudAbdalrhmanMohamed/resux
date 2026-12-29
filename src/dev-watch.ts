import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs";
import path from "node:path";

/**
 * The directories and files a dev rebuild reacts to. The dependency tree is deliberately absent: watching
 * node_modules costs one inotify watch per directory, and a Linux box with a low `fs.inotify.max_user_watches` ran
 * out on a scaffold's own dependency tree (8,442 files against a limit of 8,413), which crashed `resux dev`.
 */
const DEV_WATCH_DIRECTORIES = [
  "pages",
  "layouts",
  "components",
  "islands",
  "middleware",
  "plugins",
  "modules",
  "server",
  "composables",
  "utils",
  "assets",
  "public",
  "app",
] as const;

const DEV_WATCH_FILES = [
  "app.vue",
  "error.vue",
  "resux.config.ts",
  "resux.config.mts",
  "resux.config.js",
  "resux.config.mjs",
  "nitro.config.ts",
  "nitro.config.mts",
  "nitro.config.js",
  "nitro.config.mjs",
  "package.json",
  // Watched so the dev server can say the dependency tree changed and a restart is needed. They never trigger a build:
  // shouldSkipDevWatch excludes them from the walk for the same reason.
  "package-lock.json",
  "npm-shrinkwrap.json",
] as const;

/**
 * The paths a dev watcher may watch: the app's own source, never the dependency tree or a generated directory.
 * Only paths that exist are returned, because fs.watch throws for a missing one.
 */
export function devWatchTargets(appRoot: string): string[] {
  const root = path.resolve(appRoot);
  const targets: string[] = [];
  for (const directory of DEV_WATCH_DIRECTORIES) {
    const candidate = path.join(root, directory);
    if (existsSync(candidate)) {
      targets.push(candidate);
    }
  }
  for (const file of DEV_WATCH_FILES) {
    const candidate = path.join(root, file);
    if (existsSync(candidate)) {
      targets.push(candidate);
    }
  }
  return targets;
}

/**
 * Whether a path must never be watched or rebuilt from. Used as the chokidar `ignored` predicate (chokidar 4 and 5
 * dropped glob support, so a glob string here silently ignored nothing) and by the dev-change filter.
 */
export function devWatchIgnored(candidate: string, appRoot: string, outDir?: string): boolean {
  const resolved = path.resolve(candidate);
  const root = path.resolve(appRoot);
  const segments = resolved.split(path.sep);
  if (segments.includes("node_modules") || segments.includes(".git")) {
    return true;
  }
  // `public/_resux` is framework output, not source: the font scanner writes the files it downloads there during a
  // build. It sits inside a watched directory, so counting it made the build's own work read as an edit and the first
  // compile of a cold cache trigger one more rebuild - which is what the quiet window in the dev-server test caught.
  const generated = [".resux", ".resux-nitro", ".nitro", "dist", "public/_resux", "app/public/_resux"];
  if (outDir) {
    generated.push(path.relative(root, path.resolve(outDir)));
  }
  return generated.some((entry) => {
    const target = path.isAbsolute(entry) ? path.resolve(entry) : path.join(root, entry);
    return resolved === target || resolved.startsWith(`${target}${path.sep}`);
  });
}

/**
 * How long the queue waits for a save's events to stop arriving before it builds.
 *
 * It is a guess about the machine, and it is only the first of two filters: the content identity below is what decides
 * whether a late event is a save at all, so one save whose events land further apart than this still costs one build.
 */
export const DEV_CHANGE_COALESCE_MS = 80;

/** The identity a path has when nothing exists at it: a deletion is a change, and its second report is not. */
export const DEV_SOURCE_ABSENT = "absent";

/** Above this size a file is not read for its identity: it always rebuilds, as it did before identities existed. */
export const DEV_SOURCE_IDENTITY_LIMIT_BYTES = 1024 * 1024;

/**
 * The content of a path, for deciding whether an event is a save at all.
 *
 * `createDevChangeQueue` merges the events of one save that arrive close together, and a window is a wall-clock guess:
 * on macOS a save that keeps its mtime - the write, then the time restore `cp -p` and `rsync -t` perform - reaches the
 * watchers as two events further apart than the window, and the second one cost a second compile of content the first
 * build had already compiled. Content is what a build consumes, so content decides here: an event whose path still holds
 * the bytes the last build compiled is not a save, however late it arrives.
 *
 * Three answers, and the third is the one that keeps this honest:
 * - `"absent"` when nothing exists at the path, so a second report of the same deletion is dropped and a path that comes
 *   back with any content is not: the build that consumed the deletion recorded `"absent"`, and bytes never equal it.
 * - `"sha256:<hex>"` for a regular file small enough to read, so a save that keeps an old mtime still reads as a save
 *   when its content moved, and a touch that only moves the mtime does not.
 * - `undefined` when the content cannot be named: a directory, a special file, one above the size limit, or one that
 *   cannot be read. An event for such a path always rebuilds. The point of this function is never to drop a save, only
 *   to drop a duplicate, so anything it cannot name is treated as a save.
 */
export function devSourceIdentity(candidate: string): string | undefined {
  let stats;
  try {
    stats = statSync(candidate);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? DEV_SOURCE_ABSENT : undefined;
  }
  if (!stats.isFile() || stats.size > DEV_SOURCE_IDENTITY_LIMIT_BYTES) {
    return undefined;
  }
  try {
    return `sha256:${createHash("sha256").update(readFileSync(candidate)).digest("hex")}`;
  } catch {
    return undefined;
  }
}

/**
 * Coalesce the changes a single save produces into one rebuild.
 *
 * One save reaches the dev server several times over: Vite's chokidar watcher and the node watcher here both see it, an
 * editor's atomic save is a write plus a rename, and the fallback poller may see the same edit. Each event used to call
 * the rebuild directly, and because every caller set the dirty flag before waiting on the build in flight, N events
 * became N compiles of the whole app for one keystroke. A quiet window turns them into one, and the last path is the
 * one reported, which is the file the developer actually saved.
 */
export function createDevChangeQueue(
  onSettled: (changedPath: string) => void,
  options: { delayMs?: number; timer?: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } } = {},
) {
  const delayMs = options.delayMs ?? DEV_CHANGE_COALESCE_MS;
  const timer = options.timer ?? { setTimeout, clearTimeout };
  let pending: string | undefined;
  let handle: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    handle = undefined;
    const changedPath = pending;
    pending = undefined;
    if (changedPath !== undefined) {
      onSettled(changedPath);
    }
  };
  return {
    push(changedPath: string) {
      pending = changedPath;
      if (handle !== undefined) {
        timer.clearTimeout(handle);
      }
      handle = timer.setTimeout(flush, delayMs);
    },
    pending: () => pending !== undefined,
  };
}

type WatchFn = typeof watch;

export interface DevSourceWatcherOptions {
  /** Called with the absolute path of a changed file (or the target that changed when the name is unknown). */
  onChange: (changedPath: string) => void;
  /** Called once per target whose watcher failed, so the caller can report it and carry on with the others. */
  onError?: (error: NodeJS.ErrnoException, target: string) => void;
  /** Injectable for tests; defaults to node:fs watch. */
  watchImpl?: WatchFn;
}

export interface DevSourceWatcher {
  targets: string[];
  close: () => void;
}

/**
 * Watch the app's source with node's recursive watcher, one watcher per source target.
 *
 * A watcher that fails (ENOSPC from a low inotify limit, EPERM, a directory removed mid-watch) is reported once and
 * closed. It must never surface as an unhandled 'error' event: that is what killed `resux dev` on a box whose inotify
 * limit was lower than the project's file count, and the remaining targets plus the caller's poller still work.
 */
export function createDevSourceWatcher(
  appRoot: string,
  options: DevSourceWatcherOptions,
): DevSourceWatcher {
  const watchImpl: WatchFn = options.watchImpl ?? watch;
  const targets = devWatchTargets(appRoot);
  const watchers: FSWatcher[] = [];

  for (const target of targets) {
    let watcher: FSWatcher;
    try {
      watcher = watchImpl(target, { recursive: true }, (_event, filename) => {
        options.onChange(filename ? path.join(target, filename.toString()) : target);
      });
    } catch (error) {
      options.onError?.(error as NodeJS.ErrnoException, target);
      continue;
    }

    let reported = false;
    watcher.on("error", (error: NodeJS.ErrnoException) => {
      if (reported) {
        return;
      }
      reported = true;
      try {
        watcher.close();
      } catch {}
      options.onError?.(error, target);
    });
    watchers.push(watcher);
  }

  return {
    targets,
    close: () => {
      for (const watcher of watchers) {
        try {
          watcher.close();
        } catch {}
      }
      watchers.length = 0;
    },
  };
}

/**
 * The line printed when no OS watcher could be started, so rebuilds come from the poller alone.
 *
 * Without it the fallback is silent: a machine at its inotify limit rebuilds on the 500 ms poll with no explanation, which
 * reads as a slow framework rather than a limit being hit. Measured by holding all 8,396 watches so the watchers were
 * genuinely dead - the poller kept working and nothing said so.
 */
export function describePollerFallback(): string {
  return "[resux] File watching is unavailable, so rebuilds come from polling the source tree every 500 ms. Raise fs.inotify.max_user_watches to watch more at once.";
}

/** A one-line message for a watcher that failed, naming the limit that is usually the cause. */
export function describeDevWatchError(error: NodeJS.ErrnoException, target: string): string {
  const relative = path.basename(target);
  if (error.code === "ENOSPC") {
    return `[resux] File watching for "${relative}" stopped: the OS file-watch limit is full (ENOSPC). The dev server keeps running and falls back to polling for changes. Raise fs.inotify.max_user_watches to watch more at once.`;
  }
  return `[resux] File watching for "${relative}" stopped (${error.code ?? error.message}). The dev server keeps running and falls back to polling for changes.`;
}
