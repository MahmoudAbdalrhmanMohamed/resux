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
