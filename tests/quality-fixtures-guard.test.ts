import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// `npm run test:fixtures` builds every project under tests/fixtures. For as long as that directory held no project, the
// script walked it, found nothing to build, and exited 0: the quality chain carried a step that could not fail. These
// cases pin the three outcomes, so an empty run cannot report success again.

const scriptPath = fileURLToPath(new URL("../scripts/test-fixtures.mjs", import.meta.url));
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function workspaceWith(fixtures: Record<string, string> | null): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-fixtures-guard-"));
  roots.push(root);
  if (fixtures === null) {
    return root;
  }
  await mkdir(path.join(root, "tests", "fixtures"), { recursive: true });
  for (const [name, content] of Object.entries(fixtures)) {
    const target = path.join(root, "tests", "fixtures", name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

function runCheck(cwd: string) {
  return spawnSync(process.execPath, [scriptPath], { cwd, encoding: "utf8" });
}

describe("fixture build check", () => {
  it("fails when tests/fixtures holds no fixture project", async () => {
    const root = await workspaceWith({ "data.json": "{}" });

    const result = runCheck(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("No fixture project");
  });

  it("fails when tests/fixtures is missing entirely", async () => {
    const root = await workspaceWith(null);

    const result = runCheck(root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("tests/fixtures");
  });

  it("builds the fixture project that is there", async () => {
    const root = await workspaceWith({
      "demo/package.json": JSON.stringify({
        name: "demo-fixture",
        private: true,
        scripts: { build: "node -e \"process.exit(0)\"" },
      }),
    });

    const result = runCheck(root);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Running fixture build: tests/fixtures/demo");
  });
});
