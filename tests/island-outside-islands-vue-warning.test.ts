import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

// Discovery reads `islands/vue`. A `.vue` file at the root of `islands/` built, was served, and never mounted, with
// nothing said - the same silent shape as an island that does not server render. It now warns and names the path the
// file would have to move to.

const roots: string[] = [];

beforeEach(() => {
  delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

const ISLAND = `<template>
  <div class="counter">counter</div>
</template>
`;

async function createProject(islandPath: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-island-root-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "island-root", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  await mkdir(path.dirname(path.join(root, islandPath)), { recursive: true });
  await writeFile(path.join(root, islandPath), ISLAND, "utf8");
  return root;
}

function islandWarnings(spy: { mock: { calls: unknown[][] } }): string[] {
  return spy.mock.calls.map((call) => String(call[0] ?? "")).filter((message) => message.includes("is not rendered as an island"));
}

describe("a .vue file under islands/ but not under islands/vue", () => {
  it("warns and names the path it would have to move to, and says nothing for the supported location", async () => {
    // One test for the whole shape: the silence case is an absence assertion and would pass with the warning switched
    // off, so the root-level case is what makes removing the call fail this test.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const misplaced = await createProject("islands/Counter.vue");
    await expect(buildProject(misplaced)).resolves.toBeTruthy();
    const messages = islandWarnings(warn);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("islands/Counter.vue");
    expect(messages[0]).toContain("islands/vue/Counter.vue");

    warn.mockClear();
    const supported = await createProject("islands/vue/Counter.vue");
    await expect(buildProject(supported)).resolves.toBeTruthy();
    expect(islandWarnings(warn)).toHaveLength(0);
  }, 180_000);

  it("warns for a nested directory beside islands/vue, which discovery also does not read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = await createProject("islands/widgets/Counter.vue");

    await expect(buildProject(root)).resolves.toBeTruthy();

    const messages = islandWarnings(warn);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("islands/vue/widgets/Counter.vue");
  }, 120_000);

  it("says nothing for islands/Vue, which is the same directory on a case-insensitive filesystem", async () => {
    // Discovery joins `islands/vue`; on macOS or Windows that path resolves to `islands/Vue/`, so a file there does
    // mount and the warning must not claim it never will.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = await createProject("islands/Vue/Counter.vue");

    await expect(buildProject(root)).resolves.toBeTruthy();

    expect(islandWarnings(warn)).toHaveLength(0);
  }, 120_000);
});
