import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enforceBuiltOutputGuard } from "../src/halal-core/build-output-guard.js";

// The decision that matters is whether the build stops, not what the scan reports, so these cases go through
// enforceBuiltOutputGuard and trap process.exit. A hit that only exists because a content hash contains four letters
// must not stop a clean build; anything anyone wrote, including a filename the project chose, must still stop it. A term
// inside a longer run of letters or digits is a name, not something anyone wrote, so it does not stop a build either.
const TERM = ["c", "s", "a", "M"].join("");
const CHUNK_HASH = `${TERM}-KMr`;

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function appWith(serverFile: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-generated-names-enforce-"));
  roots.push(root);
  const target = path.join(root, ".output/server/index.mjs");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, serverFile);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "probe-app", version: "0.0.0" }));
  return root;
}

/** Runs the guard and reports the exit code it asked for, or null when the build continued. */
async function exitCodeFor(root: string): Promise<number | null> {
  const codes: number[] = [];
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    codes.push(code ?? 0);
    throw new Error(`exit ${code ?? 0}`);
  }) as never);
  try {
    await enforceBuiltOutputGuard(root);
  } catch (error) {
    if (!/^exit /.test((error as Error).message)) throw error;
  }
  return codes.length > 0 ? codes[0] : null;
}

describe("built-output guard and generated names", () => {
  it("continues when the hit exists only inside a generated chunk name", async () => {
    const root = await appWith(`const lazy = () => import("./chunks/raw/m68.${CHUNK_HASH}.mjs");\n`);
    expect(await exitCodeFor(root)).toBeNull();
  });

  // Changed deliberately with the word-boundary rule: a written identifier is a name, and a name is not content.
  it("continues for an identifier, which is a name", async () => {
    const root = await appWith(`const ${TERM}Detection = 1;\nexport default ${TERM}Detection;\n`);
    expect(await exitCodeFor(root)).toBeNull();
  });

  it("still stops the build for a name the project chose", async () => {
    const root = await appWith(`import("./chunks/raw/${TERM}-notes.mjs");\n`);
    expect(await exitCodeFor(root)).toBe(1);
  });

  it("still stops the build for a written string", async () => {
    const root = await appWith(`const title = "${TERM} images";\nexport default title;\n`);
    expect(await exitCodeFor(root)).toBe(1);
  });
});
