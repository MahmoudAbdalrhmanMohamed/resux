/**
 * The lines `resux dev` prints around a compile.
 *
 * A dev server that rebuilds on a change said nothing while a build was running: the terminal sat still between the
 * request and the response, so a stall behind a build looked exactly like a stall with no cause. Measured on the Windows
 * CI job, a test waited 180 seconds for a page and could not say whether the server was compiling, was waiting on
 * something, or had died - the child's output carried its middleware lines and its announcement and nothing in between.
 *
 * Two shapes, for two different reasons. The initial compile, before anything listens, prints a start line and a
 * completion line, because there is nothing else on screen while it runs. A rebuild prints a completion line only: a
 * save-on-change editor rebuilds every few seconds while someone types, and a pair each time turns the terminal into a
 * scroll, while a rebuild that never completes prints no completion line at all - which is the signal that matters.
 *
 * The start line is reliable because the compile is asynchronous: a build that threw synchronously before returning its
 * promise would print nothing, and every path here goes through `runCompilerBuild`, which is async.
 */

const PREFIX = "[resux] ";

/** The line printed when a compile begins. */
export function describeCompileStart(): string {
  return `${PREFIX}compiling...`;
}

/**
 * The line printed when a compile ends, with how long it took. A failure carries the first line of the error, which is
 * the part that names the file and the problem; the stack the caller already prints has the rest.
 */
export function describeCompileEnd(outcome: { durationMs: number; error?: unknown }): string {
  const seconds = `${(Math.max(0, outcome.durationMs) / 1000).toFixed(1)}s`;
  if (outcome.error === undefined) {
    return `${PREFIX}compiled in ${seconds}`;
  }
  const message = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
  const firstLine = message.split("\n", 1)[0]?.trim() ?? "";
  return `${PREFIX}compile failed after ${seconds}: ${firstLine}`;
}

/** The variable a test sets to have the dev server say when it has drained. Off by default; see below. */
export const DEV_IDLE_LOG_ENV = "RESUX_DEV_IDLE_LOG";

/**
 * The line printed when the dev server has nothing left to build, and only when `RESUX_DEV_IDLE_LOG=1`.
 *
 * A test that wants to know when the server is idle has nothing to wait on otherwise: it can only sleep and hope, and a
 * compile that lands after that sleep reads as "the server rebuilt with nothing edited". This says it once per drained
 * build, so the answer to "is it idle" comes from the server instead of from a stopwatch.
 *
 * Off unless asked for, because a rebuild prints one completion line for a reason: an editor that saves on change
 * rebuilds every few seconds while someone types, and a second line each time turns the terminal into a scroll. The
 * person at the terminal gains nothing from it; the test gains everything.
 */
export function describeDevIdle(): string {
  return `${PREFIX}dev idle`;
}

/** Whether this process was asked to log the drained line. */
export function logsDevIdle(): boolean {
  return process.env[DEV_IDLE_LOG_ENV] === "1";
}

/** The variable a test sets to have the dev server say what made it rebuild. Off by default. */
export const DEV_DIRTY_LOG_ENV = "RESUX_DEV_DIRTY_LOG";

/** Whether this process was asked to log why it rebuilds. */
export function logsDevDirty(): boolean {
  return process.env[DEV_DIRTY_LOG_ENV] === "1";
}

/** The line printed when a watcher event is queued for a rebuild, naming the watcher that delivered it. */
export function describeDevChange(watcher: string, changedPath: string): string {
  return `${PREFIX}dev change ${watcher} ${changedPath}`;
}

/**
 * The line printed when an event carries content the last build already compiled, so it costs no build.
 *
 * The queue merges the events of one save that arrive close together; this is the record of the ones that arrive later,
 * which is the shape macOS delivers for a save that keeps its mtime. It says which watcher and which path, because the
 * point of the line is that a machine nobody can log into explains itself in a failure message.
 */
export function describeDevRepeat(watcher: string, changedPath: string): string {
  return `${PREFIX}dev skip ${watcher} ${changedPath} (content unchanged since the build that compiled it)`;
}

/** The line printed when a call decides it has something to build, and why. */
export function describeDevBuildStart(reason: string, detail: string): string {
  return `${PREFIX}dev build ${reason}${detail ? ` ${detail}` : ""}`;
}

/**
 * The line printed when a lockfile changes.
 *
 * A dependency change is not a source change: the running server holds the old module graph and Vite's optimizer cache,
 * so a compile cannot pick the new packages up, and rebuilding would only say that something happened. Saying it needs a
 * restart turns a silently stale graph into a state the person knows about.
 */
export function describeDevLockfileChange(fileName: string): string {
  return `${PREFIX}dev: ${fileName} changed, so the dependency tree did. Restart the dev server to pick it up.`;
}
