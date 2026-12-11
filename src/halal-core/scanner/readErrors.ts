// Shared shape for a scan input that exists and cannot be read. The scanner's rule is that unreadable content throws
// naming the path: a folder that cannot be listed contributes no content, and a scan that silently covers nothing
// passes every rule.
export function isMissingPathError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

export function describeReadError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function unreadableScanInput(target: string, action: string, error: unknown): Error {
  return new Error(
    `[resux-halal-core] Cannot scan ${target}: ${action} (${describeReadError(error)}). `
    + "Halal Core does not skip content it cannot read, because it would go unscanned.",
  );
}

// Run one read whose failure must stop the scan, naming the target and what was being done to it. The guard lives
// here so each caller keeps only its own target and action; the action strings differ on purpose, because "the
// folder could not be listed" and "the env file could not be read" send a reader to different places.
export function readScanInput<T>(target: string, action: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw unreadableScanInput(target, action, error);
  }
}

// The same guard for a path that may legitimately have vanished between the check and the read. ENOENT returns null
// and the caller decides what skipping means there; anything else stops the scan. A vanished path is not unreadable
// content, which is why it cannot share the throwing path.
export function readScanInputOrNull<T>(target: string, action: string, read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (isMissingPathError(error)) {
      return null;
    }
    throw unreadableScanInput(target, action, error);
  }
}
