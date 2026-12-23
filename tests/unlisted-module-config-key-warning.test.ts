import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

// A top-level key that a built-in module would read, written without that module in `modules`, was inert and silent:
// `i18n: { locales: [...] }` is a known config key, so the unknown-key warning said nothing, and the module that reads
// it was not listed, so nothing applied it. The mirror of the misplaced-key gate: there the module cannot claim the
// key, here it can and is simply absent, which is a warning naming the modules entry rather than a build error.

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

async function createProject(config: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-unlisted-module-key-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "unlisted-module-key", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  await writeFile(path.join(root, "resux.config.ts"), config, "utf8");
  return root;
}

function warningsFor(spy: { mock: { calls: unknown[][] } }, key: string): string[] {
  return spy.mock.calls
    .map((call) => String(call[0] ?? ""))
    .filter((message) => message.includes(`"${key}"`));
}

describe("a top-level config key whose module is not listed", () => {
  it("warns and names the modules entry to add", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = await createProject(
      `export default defineResuxConfig({ i18n: { defaultLocale: "en" } });\n`,
    );

    // The build itself is fine: the config is valid, the key is known, only nothing reads it.
    await expect(buildProject(root)).resolves.toBeTruthy();

    const messages = warningsFor(warn, "i18n");
    expect(messages.length).toBeGreaterThan(0);
    expect(messages[0]).toContain('modules: ["resux:i18n"]');
    expect(messages[0]).toContain("nothing written there is applied");
  }, 120_000);

  it("says nothing when the module that reads the key is listed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = await createProject(
      `export default defineResuxConfig({ i18n: { defaultLocale: "en" }, modules: ["resux:i18n"] });\n`,
    );

    await expect(buildProject(root)).resolves.toBeTruthy();

    expect(warningsFor(warn, "i18n")).toHaveLength(0);
  }, 120_000);

  it("says nothing when the module is listed as a tuple with its own options", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = await createProject(
      `export default defineResuxConfig({ modules: [["resux:i18n", { defaultLocale: "en" }]] });\n`,
    );

    await expect(buildProject(root)).resolves.toBeTruthy();

    expect(warningsFor(warn, "i18n")).toHaveLength(0);
  }, 120_000);

  it("keeps the build error for a key that names a module which cannot claim it", async () => {
    const root = await createProject(
      `export default defineResuxConfig({ security: { contentSecurityPolicy: "default-src 'self'" } });\n`,
    );

    await expect(buildProject(root)).rejects.toThrow(/is a built-in module, not a config key/);
  }, 120_000);
});
