import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enforceBuiltOutputGuard } from "../src/halal-core/build-output-guard.js";

// Changed deliberately, twice. This file first pinned that a hit inside a generated name was reported and the build
// continued; then that nothing was excused, so every hit was a review finding. Now the rule itself stops at a name: a
// term inside a longer run of letters or digits is a name, and a name is not content, so there is no hit to report. What
// the printing does is still pinned here, through written text beside a name.
const TERM = ["c", "s", "a", "m"].join("");
const GENERATED_NAME = `__apoezgtgnum4zxl${TERM}rrf2gayqqraz1xxdm3ek`;

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function appWith(serverFile: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-generated-name-"));
  roots.push(root);
  const target = path.join(root, ".output/server/index.mjs");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, serverFile);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "probe-app", version: "0.0.0" }));
  return root;
}

async function run(root: string): Promise<{ code: number | null; errors: string[] }> {
  const codes: number[] = [];
  const errors: string[] = [];
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    codes.push(code ?? 0);
    throw new Error(`exit ${code ?? 0}`);
  }) as never);
  vi.spyOn(console, "warn").mockImplementation((() => {}) as never);
  vi.spyOn(console, "error").mockImplementation(((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  }) as never);
  try {
    await enforceBuiltOutputGuard(root);
  } catch (error) {
    if (!/^exit /.test((error as Error).message)) throw error;
  }
  return { code: codes.length > 0 ? codes[0] : null, errors };
}

describe("a hit inside a generated name", () => {
  it("refuses the build for review, and prints the offset in the file", async () => {
    const { code, errors } = await run(await appWith(`var ${GENERATED_NAME}=1;\nexport const t = "${TERM} images";\n`));

    expect(code).toBe(1);
    const printed = errors.join("\n");
    expect(printed).toContain(".output/server/index.mjs");
    expect(printed).toMatch(/offset \d+ in the file/);
    // The location line masks the matched letters; the report above it is the rule's own text.
    const locationLine = printed.split("\n").find((line) => line.includes("offset ") && line.includes(".output/")) ?? "";
    expect(locationLine.toLowerCase()).not.toContain(TERM);
  });

  it("says the same thing on every build that hits it, not only the first", async () => {
    const root = await appWith(`var ${GENERATED_NAME}=1;\nexport const t = "${TERM} images";\n`);
    const first = await run(root);
    const second = await run(root);
    expect(first.code).toBe(1);
    expect(second.code).toBe(1);
    expect(second.errors.join("\n")).toMatch(/offset \d+ in the file/);
  });

  it("serves a bundle with no hit", async () => {
    const { code } = await run(await appWith(`var m68 = 1;\nexport default m68;\n`));
    expect(code).toBeNull();
  });

  it("serves a bundle whose only hit is inside a generated name", async () => {
    const { code, errors } = await run(await appWith(`var ${GENERATED_NAME}=1;\nexport default ${GENERATED_NAME};\n`));
    expect(code).toBeNull();
    expect(errors.join("\n")).toBe("");
  });
});
