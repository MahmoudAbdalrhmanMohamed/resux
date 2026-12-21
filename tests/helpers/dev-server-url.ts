/**
 * The URL a `resux dev` child announces, and a wait that fails loudly instead of guessing.
 *
 * `resux dev` walks forward from the port it was given when that port is taken, and then announces the port it actually
 * bound. A test that keeps using the port it asked for is talking to a socket it never held: it can wait out its whole
 * deadline against nothing (which is what a 180-second timeout with no explanation looks like), and when something else
 * is listening there it can silently talk to the wrong process. The announcement is the only address worth trusting.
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
