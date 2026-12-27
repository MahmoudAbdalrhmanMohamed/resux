/**
 * The URL a `resux dev` child announces, and a wait that fails loudly instead of guessing.
 *
 * The banner is the only address worth trusting. A test that keeps using the port it asked for is talking to a socket
 * it never held: it can wait out its whole deadline against nothing (which is what a 180-second timeout with no
 * explanation looks like), and when something else is listening there it can silently talk to the wrong process.
 *
 * A port a test asked for explicitly is not walked forward from. `resux dev` refuses an explicit `--port` that is
 * taken - "Port <n> is already in use. Stop what is listening there, or pass a different --port." (`src/cli.ts`) - and
 * only walks forward when no port was named. So a test that probes for a free port and then passes it has a window
 * between the probe and the bind in which anything else on the machine can take it, and the child exits instead of
 * starting. That is a race in the test, not a defect in the server, and it fails the whole file because the server
 * never came up. `waitForAnnouncedDevServerUrlWithPortRetry` below closes it by starting again on a fresh port.
 */

const ANNOUNCEMENT = /Resux dev server running at (https?:\/\/\S+)/;

/** The URL the child has announced so far, or null while it has not announced one. */
export function announcedDevServerUrl(output: string): string | null {
  const match = ANNOUNCEMENT.exec(output);
  if (!match) {
    return null;
  }
  // The dev server binds every interface by default, so the banner carries the wildcard address rather than one a
  // request can be sent to.
  return match[1].replace("[::]", "127.0.0.1").replace("0.0.0.0", "127.0.0.1");
}

export interface AnnouncedDevServerOptions {
  /** The child's output so far, read fresh on every poll. */
  readOutput: () => string;
  /** The spawned child, so a server that dies is reported as dead rather than waited on. */
  child: { exitCode: number | null; signalCode: NodeJS.Signals | null };
  deadlineMs?: number;
}

/**
 * Waits for the dev server's announcement and returns the URL it gave. Throws with the child's output when the child
 * exits first or the deadline passes, because a bare timeout says nothing about why the server never arrived.
 */
export async function waitForAnnouncedDevServerUrl(options: AnnouncedDevServerOptions): Promise<string> {
  const deadlineMs = options.deadlineMs ?? 120_000;
  const started = Date.now();
  while (Date.now() - started < deadlineMs) {
    const announced = announcedDevServerUrl(options.readOutput());
    if (announced) {
      return announced;
    }
    if (options.child.exitCode !== null || options.child.signalCode !== null) {
      throw new Error(
        `The dev server exited before it announced a port (exit ${options.child.exitCode ?? options.child.signalCode}). Output:\n${options.readOutput().slice(-4000)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(
    `The dev server did not announce a port within ${deadlineMs}ms. Output:\n${options.readOutput().slice(-4000)}`,
  );
}

/** The message the CLI prints when an explicit `--port` is taken, which is the one failure worth another attempt. */
const PORT_TAKEN = /Port \d+ is already in use/;

export interface DevServerAttempt {
  /** The port this attempt asked for, named in the failure when every attempt loses the race. */
  port: number;
  /** The spawned child, so an attempt that dies is reported as dead rather than waited on. */
  child: { exitCode: number | null; signalCode: NodeJS.Signals | null };
  /** The child's output so far, read fresh on every poll. */
  readOutput: () => string;
  /** Ends this attempt before the next one starts. */
  stop: () => Promise<void> | void;
}

export interface RetryingDevServerOptions {
  /** Starts one attempt: pick a port nothing holds, spawn the server on it, and return the handles the wait needs. */
  start: () => Promise<DevServerAttempt> | DevServerAttempt;
  /**
   * How many attempts to make in total, the first included. Defaults to three.
   *
   * Three, because the race is between the probe that finds a free port and the bind a moment later: one loss is
   * plausible on a machine running the rest of the suite beside this file, and two in a row after a fresh port is
   * rare enough that a fourth attempt would only make a real failure slower to report. The bound is here rather than
   * in the caller so a test cannot retry forever and call the result green.
   */
  attempts?: number;
  /** Passed to each attempt's wait. */
  deadlineMs?: number;
}

/**
 * Starts the dev server, and starts it again on a fresh port when an attempt loses the port race.
 *
 * A failure that is not the port race is thrown unchanged, with the child's own output, so a compile error or a crash
 * still reads as itself and is never retried.
 */
export async function waitForAnnouncedDevServerUrlWithPortRetry(
  options: RetryingDevServerOptions,
): Promise<{ url: string; port: number; attempts: number }> {
  const attempts = options.attempts ?? 3;
  const tried: Array<{ port: number; reason: string }> = [];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const started = await options.start();
    try {
      const url = await waitForAnnouncedDevServerUrl({
        readOutput: started.readOutput,
        child: started.child,
        deadlineMs: options.deadlineMs,
      });
      return { url, port: started.port, attempts: attempt };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // The line that names the port, not the wrapper's first line: the wrapper says the child exited, and the
      // child is the one that said which port it could not have.
      const reason =
        message.split("\n").find((line) => PORT_TAKEN.test(line)) ?? message.split("\n")[0];
      tried.push({ port: started.port, reason });
      await started.stop();
      if (!PORT_TAKEN.test(message)) {
        throw error;
      }
      if (attempt === attempts) {
        const ports = tried.map((entry) => entry.port).join(", ");
        throw new Error(
          `The dev server could not start after ${attempts} attempts, each on a port that was free when it was probed and taken when it was bound. Ports tried: ${ports}. Last error: ${tried[tried.length - 1].reason}`,
        );
      }
    }
  }
  // Unreachable: the loop returns on success and throws on the last attempt.
  throw new Error(`The dev server could not start after ${attempts} attempts.`);
}
