/**
 * The window that proves nothing happened, for a spawned dev server.
 *
 * A sleep cannot fail: if the server keeps rebuilding, the assertions after it read a count that moved and report
 * "no compile" about a build that did happen. This watches the counts that only grow when the server does something,
 * for the whole window, and throws naming each of them and how far it moved, so the absence is measured rather than
 * assumed. It returns once every count has been still for quietMs - the same window a sleep used to hold, with a
 * failure mode attached.
 *
 * The signals are passed in rather than fixed here because two callers watch different things: one has a reload
 * stream and a compile count, the other has the drained-build line and a compile count. Watching both kinds matters -
 * a compile that sends no reload frame is invisible to the reload counter alone.
 */
export interface QuietSignal {
  /** What the count is called in the failure message, plural: "reloads", "compiles", "drains". */
  name: string;
  /** The count itself, read fresh on every poll. */
  count: () => number;
}

export interface QuietWindowOptions {
  /** The counts that must stay still. */
  signals: QuietSignal[];
  /** Everything the child has printed so far, for the failure message. */
  readOutput: () => string;
  /** How long every count must stay still. */
  quietMs: number;
  /** What the window is proving, used as the first words of the failure. */
  label: string;
}

const POLL_MS = 100;
const DEADLINE_MS = 30_000;

export async function waitForQuiet(options: QuietWindowOptions): Promise<void> {
  const deadline = Date.now() + DEADLINE_MS;
  const seen = options.signals.map((signal) => signal.count());
  let quietSince = Date.now();
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    let moved = false;
    options.signals.forEach((signal, index) => {
      const current = signal.count();
      if (current !== seen[index]) {
        seen[index] = current;
        moved = true;
      }
    });
    if (moved) {
      quietSince = Date.now();
    }
    if (Date.now() - quietSince >= options.quietMs) {
      return;
    }
  }
  const counts = options.signals.map((signal, index) => `${seen[index]} ${signal.name}`).join(" and ");
  throw new Error(
    `${options.label}: the server never went quiet, ${counts} and still counting. Server output:\n${options.readOutput().slice(-2500)}`,
  );
}
