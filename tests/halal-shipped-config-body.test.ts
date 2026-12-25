import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// A deployment starts with no resux.config in its working directory, so the request-body guard has to take its policy
// from the compiled config the build shipped. These cases run the real default lookup from a deployment root. Each one
// loads its own copy of the runtime, because the resolved policy is cached for the life of the process.
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.resetModules();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function rawChunkFor(config: Record<string, unknown>): string {
  const source = `export default ${JSON.stringify(config, null, 2)};`;
  return `// ROLLUP_NO_REPLACE \n const config = ${JSON.stringify(source)};\n\nexport { config as default };\n`;
}

/** A deployment root: the shipped config, no source config anywhere. */
async function deploymentWith(config: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-shipped-body-"));
  roots.push(root);
  const chunk = path.join(root, ".output", "server", "chunks", "raw", "config.mjs");
  await mkdir(path.dirname(chunk), { recursive: true });
  await writeFile(chunk, rawChunkFor(config));
  return root;
}

function eventWithBody(body: unknown) {
  const payload = Buffer.from(JSON.stringify(body));
  const req = {
    async *[Symbol.asyncIterator]() {
      yield payload;
    },
  };
  return { path: "/api/echo", node: { req } } as never;
}

async function readHalalBodyIn(root: string) {
  const previousCwd = process.cwd();
  process.chdir(root);
  try {
    const { readHalalBody } = await import("../src/halal-core/runtime/index.js");
    return readHalalBody;
  } finally {
    process.chdir(previousCwd);
  }
}

describe("request-body scanning in a deployment", () => {
  it("refuses a flagged body using the policy the build shipped", async () => {
    const root = await deploymentWith({ halalAI: { categories: { gambling: "block" } } });
    const readHalalBody = await readHalalBodyIn(root);

    const previousCwd = process.cwd();
    process.chdir(root);
    try {
      await expect(readHalalBody(eventWithBody({ note: "casino night" }), { appRoot: root })).rejects.toThrow(
        /did not pass the Resux halal compliance check/,
      );
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("takes the shipped policy's decision, not the defaults", async () => {
    const root = await deploymentWith({ halalAI: { categories: { gambling: "allow" } } });
    const readHalalBody = await readHalalBodyIn(root);

    const previousCwd = process.cwd();
    process.chdir(root);
    try {
      await expect(readHalalBody(eventWithBody({ note: "casino night" }), { appRoot: root })).resolves.toEqual({ note: "casino night" });
    } finally {
      process.chdir(previousCwd);
    }
  });
});
