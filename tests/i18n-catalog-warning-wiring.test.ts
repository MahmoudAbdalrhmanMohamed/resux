import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18nModule, { defineI18nConfig } from "../src/i18n/index.js";
import { resetMessageCatalogWarnings } from "../src/i18n/messageCatalog.js";

// The helper tests cover what the warning says. This covers that the i18n module actually calls it: a project whose
// configured catalog is broken must hear about it during setup, not render an empty page in silence.

const roots: string[] = [];
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetMessageCatalogWarnings();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  warn.mockRestore();
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function runSetup(rootDir: string, messages: Record<string, string>): Promise<void> {
  const context = {
    rootDir,
    options: { i18n: { locales: [{ code: "en", language: "en-US" }], messages } },
    extendRuntimeConfig: () => {},
    // The module registers its locale switcher, so a hand-built context has to offer the method a real one has.
    addComponent: () => {},
  } as unknown as Parameters<typeof i18nModule.setup>[1];
  await i18nModule.setup({ locales: [{ code: "en", language: "en-US" }], messages } as never, context);
}

describe("the i18n module reports a catalog it could not load", () => {
  it("warns when the configured catalog file does not exist", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-i18n-wiring-"));
    roots.push(root);

    await runSetup(root, { en: "locales/missing.json" });

    expect(warn).toHaveBeenCalled();
    const text = warn.mock.calls.map((call) => call.join(" ")).join("\n");
    expect(text).toContain("locales/missing.json");
  });

  it("warns when the configured catalog is not valid JSON", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-i18n-wiring-"));
    roots.push(root);
    await writeFile(path.join(root, "broken.json"), "{ not json", "utf8");

    await runSetup(root, { en: "broken.json" });

    expect(warn).toHaveBeenCalled();
    const text = warn.mock.calls.map((call) => call.join(" ")).join("\n");
    expect(text).toContain("broken.json");
  });

  it("stays quiet for a catalog that loads", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-i18n-wiring-"));
    roots.push(root);
    await writeFile(path.join(root, "en.json"), JSON.stringify({ hello: "Hello" }), "utf8");

    await runSetup(root, { en: "en.json" });

    expect(warn).not.toHaveBeenCalled();
  });
});

describe("defineI18nConfig still types a config", () => {
  it("returns the config it was given", () => {
    const config = defineI18nConfig({ locales: [{ code: "en", language: "en-US" }] });
    expect(config.locales?.[0]?.code).toBe("en");
  });
});
