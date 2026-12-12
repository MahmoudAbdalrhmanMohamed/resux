import { existsSync, watch, type FSWatcher } from "node:fs";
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
  const generated = [".resux", ".resux-nitro", ".nitro", "dist"];
  if (outDir) {
    generated.push(path.relative(root, path.resolve(outDir)));
  }
  return generated.some((entry) => {
    const target = path.isAbsolute(entry) ? path.resolve(entry) : path.join(root, entry);
    return resolved === target || resolved.startsWith(`${target}${path.sep}`);
  });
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

/** A one-line message for a watcher that failed, naming the limit that is usually the cause. */
export function describeDevWatchError(error: NodeJS.ErrnoException, target: string): string {
  const relative = path.basename(target);
  if (error.code === "ENOSPC") {
    return `[resux] File watching for "${relative}" stopped: the OS file-watch limit is full (ENOSPC). The dev server keeps running and falls back to polling for changes. Raise fs.inotify.max_user_watches to watch more at once.`;
  }
  return `[resux] File watching for "${relative}" stopped (${error.code ?? error.message}). The dev server keeps running and falls back to polling for changes.`;
}
