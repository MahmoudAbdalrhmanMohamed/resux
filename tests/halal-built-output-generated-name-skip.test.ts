import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enforceBuiltOutputGuard } from "../src/halal-core/enforce.js";

// A build that fails because a content hash happens to spell a banned sequence fails at random: the same source builds
// one day and does not the next, and the message argues against its own verdict. A hit that sits only inside a generated
// name is reported and skipped. Anything anyone wrote still stops the build.
const TERM = ["c", "s", "a", "M"].join("");

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function appWith(serverFile: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-generated-name-skip-"));
  roots.push(root);
  const target = path.join(root, ".output/server/index.mjs");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, serverFile);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "probe-app", version: "0.0.0" }));
  return root;
}

async function run(root: string): Promise<{ code: number | null; warnings: string[] }> {
  const codes: number[] = [];
  const warnings: string[] = [];
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    codes.push(code ?? 0);
    throw new Error(`exit ${code ?? 0}`);
  }) as never);
  vi.spyOn(console, "warn").mockImplementation(((...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  }) as never);
  vi.spyOn(console, "error").mockImplementation((() => {}) as never);
  try {
    await enforceBuiltOutputGuard(root);
  } catch (error) {
    if (!/^exit /.test((error as Error).message)) throw error;
  }
  return { code: codes.length > 0 ? codes[0] : null, warnings };
}

describe("built output, a hit that exists only inside a generated name", () => {
  it("builds, and says it skipped the hit and why", async () => {
    // A 42-character generated name with the term buried inside it, the shape a real chunk hash took on the failing run.
    const root = await appWith(`const n = "__apoezgtgnum4zxl${TERM}rrf2gayqqraz1xxdm3ek";\nexport default n;\n`);

    const { code, warnings } = await run(root);

    expect(code).toBeNull();
    expect(warnings.join("\n")).toContain("generated name");
    expect(warnings.join("\n")).toContain("Skipped for that reason");
  });

  it("says it skipped on every build that hits it, not only the first", async () => {
    const root = await appWith(`const n = "__apoezgtgnum4zxl${TERM}rrf2gayqqraz1xxdm3ek";\nexport default n;\n`);

    const first = await run(root);
    const second = await run(root);

    expect(first.code).toBeNull();
    expect(second.code).toBeNull();
    for (const warnings of [first.warnings, second.warnings]) {
      const text = warnings.join("\n");
      expect(text).toContain("generated name");
      expect(text).toContain("Skipped for that reason");
      // The location, not only the verdict: a skip has to be checkable.
      expect(text).toContain(".output/server/index.mjs");
    }
  });

  it("still stops the build when the same term is in text anyone wrote", async () => {
    const root = await appWith(`export const label = "notes about ${TERM}";\n`);

    const { code } = await run(root);

    expect(code).toBe(1);
  });
});
