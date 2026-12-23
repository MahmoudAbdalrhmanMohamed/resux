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
  it("warns when the module is absent, and stays silent for both forms that list it", async () => {
    // One test for the whole shape on purpose: the two silence cases are absence assertions and pass trivially with the
    // warning switched off, so on their own they cannot show the warning exists. This one fails if the call is removed.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const absent = await createProject(`export default defineResuxConfig({ i18n: { defaultLocale: "en" } });\n`);
    await expect(buildProject(absent)).resolves.toBeTruthy();
    const messages = warningsFor(warn, "i18n");
    expect(messages.length).toBeGreaterThan(0);
    expect(messages[0]).toContain('modules: ["resux:i18n"]');
    expect(messages[0]).toContain("nothing written there is applied");

    warn.mockClear();
    const listed = await createProject(
      `export default defineResuxConfig({ i18n: { defaultLocale: "en" }, modules: ["resux:i18n"] });\n`,
    );
    await expect(buildProject(listed)).resolves.toBeTruthy();
    expect(warningsFor(warn, "i18n")).toHaveLength(0);

    warn.mockClear();
    const tuple = await createProject(
      `export default defineResuxConfig({ modules: [["resux:i18n", { defaultLocale: "en" }]] });\n`,
    );
    await expect(buildProject(tuple)).resolves.toBeTruthy();
    expect(warningsFor(warn, "i18n")).toHaveLength(0);
  }, 180_000);

  it("stays silent when a module entry exists at that name but does not claim the key", async () => {
    // The message must never say "not listed" about a name the reader can see in their modules array. A local module
    // written at that position does not claim the key, so nothing reads it - and that is a missing warning rather than
    // a wrong one.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = await createProject(
      `export default defineResuxConfig({ i18n: { defaultLocale: "en" }, modules: ["./i18n.ts"] });\n`,
    );
    await writeFile(
      path.join(root, "i18n.ts"),
      `export default defineResuxModule({ setup() {} });\n`,
      "utf8",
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
