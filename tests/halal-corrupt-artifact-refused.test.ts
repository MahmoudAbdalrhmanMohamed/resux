import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enforcePreviewGuard } from "../src/halal-core/enforce.js";
import { UNSCANNED_MARKER_FILE } from "../src/halal-core/report/unscannedMarker.js";

// A file that exists and cannot be read must never be read as a file that is not there. Both records this guard uses
// return undefined for "nothing to check", so a corrupt one has to be refused, not treated as absent - otherwise an
// artifact whose report someone mangled, or whose marker someone mangled, would serve with nothing checked at all.
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function outDirWith(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-corrupt-artifact-"));
  roots.push(root);
  const outDir = path.join(root, ".output");
  await mkdir(outDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(outDir, name), content);
  }
  return outDir;
}

function exitCodeFor(outDir: string): number | null {
  const codes: number[] = [];
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    codes.push(code ?? 0);
    throw new Error(`exit ${code ?? 0}`);
  }) as never);
  vi.spyOn(console, "error").mockImplementation((() => {}) as never);
  vi.spyOn(console, "warn").mockImplementation((() => {}) as never);
  try {
    enforcePreviewGuard(outDir);
  } catch (error) {
    if (!/^exit /.test((error as Error).message)) throw error;
  }
  return codes.length > 0 ? codes[0] : null;
}

describe("an artifact whose records cannot be read is refused, not served", () => {
  it("refuses a report that exists but does not parse", async () => {
    const outDir = await outDirWith({ "halal-report.json": "{ this is not json" });

    expect(exitCodeFor(outDir)).toBe(1);
  });

  it("refuses a never-scanned marker that exists but does not parse", async () => {
    const outDir = await outDirWith({ [UNSCANNED_MARKER_FILE]: "{ this is not a marker" });

    expect(exitCodeFor(outDir)).toBe(1);
  });

  it("refuses an artifact with no report and no marker at all", async () => {
    const outDir = await outDirWith({});

    expect(exitCodeFor(outDir)).toBe(1);
  });
});
