import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readHalalBody } from "../src/halal-core/runtime/index.js";

// The default policy promise is cached for the life of the process, so this test needs a module registry of its own:
// every other test in the suite that scans a body fills that cache before this file runs.
describe("halal request-body scanning policy cache", () => {
  // A config that failed to load once must not keep every later scan failing after the project fixes it, so the
  // failure clears the cache and the next call tries again.
  function eventWithBody(body: unknown): Parameters<typeof readHalalBody>[0] {
    const payload = Buffer.from(JSON.stringify(body));
    const req = {
      async *[Symbol.asyncIterator]() {
        yield payload;
      },
    };
    return { path: "/api/echo", node: { req } } as unknown as Parameters<typeof readHalalBody>[0];
  }

  it("loads the policy again on the next call after a broken config is fixed", async () => {
    const root = path.join(os.tmpdir(), `resux-body-policy-reset-${Date.now()}`);
    await mkdir(root, { recursive: true });
    const configPath = path.join(root, "resux.config.ts");
    await writeFile(
      configPath,
      ['export default { projectName: "Broken" };', 'throw new Error("config exploded at import");', ""].join("\n"),
    );

    const previousCwd = process.cwd();
    process.chdir(root);
    try {
      // The policy is unknown, so the body is refused through the framework's own 451, not thrown as a config error.
      await expect(readHalalBody(eventWithBody({ note: "fresh bread" }), { appRoot: root })).rejects.toMatchObject({
        statusCode: 451,
        message: expect.stringContaining("halal_config_error"),
      });

      await writeFile(configPath, 'export default { projectName: "Fixed" };\n');

      await expect(readHalalBody(eventWithBody({ note: "fresh bread" }), { appRoot: root })).resolves.toEqual({ note: "fresh bread" });
    } finally {
      process.chdir(previousCwd);
    }
  });
});
