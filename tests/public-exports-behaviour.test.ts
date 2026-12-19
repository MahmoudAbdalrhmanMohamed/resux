import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createI18nHeadEntry, useSwitchLocalePath } from "resuxjs/i18n";
import { defineLazyPackage, usePackageReady } from "resuxjs/runtime";

// The exports a project's own code calls had no test evidence: nothing broke if they stopped doing what they exist for.
// Each case here pins the behaviour the export is for, on the thing it acts on - a real package resolved through the
// runtime's own loader, a device string, a configured i18n app - so the assertion fails when the behaviour breaks.

const FIXTURE_PACKAGE = "resux-lazy-fixture-pkg";
const fixtureDir = path.join(process.cwd(), "node_modules", FIXTURE_PACKAGE);

beforeAll(async () => {
  await mkdir(fixtureDir, { recursive: true });
  await writeFile(
    path.join(fixtureDir, "package.json"),
    JSON.stringify({ name: FIXTURE_PACKAGE, version: "1.0.0", type: "module", main: "index.js", exports: "./index.js" }),
    "utf8",
  );
  await writeFile(
    path.join(fixtureDir, "index.js"),
    "export default { kind: \"default\" };\nexport const named = { kind: \"named\" };\n",
    "utf8",
  );
});

afterAll(async () => {
  await rm(fixtureDir, { recursive: true, force: true });
});

afterEach(() => {
  delete (globalThis as { __RESUX_APP__?: unknown }).__RESUX_APP__;
  delete (globalThis as { __RESUX__?: unknown }).__RESUX__;
});

describe("defineLazyPackage and usePackageReady", () => {
  it("loads the package once, reports it ready only after it loaded, and keeps the promise", async () => {
    expect(usePackageReady(FIXTURE_PACKAGE)).toBe(false);

    const load = defineLazyPackage(FIXTURE_PACKAGE);
    const [first, second] = await Promise.all([load(), load()]);

    // The package's default export is what a loader resolves to, and both callers share one import.
    expect(first).toEqual({ kind: "default" });
    expect(second).toEqual({ kind: "default" });
    expect(usePackageReady(FIXTURE_PACKAGE)).toBe(true);
    expect(await load()).toEqual({ kind: "default" });
  });

  it("resolves a named export when the loader names one, and says which name was missing", async () => {
    await expect(defineLazyPackage(FIXTURE_PACKAGE, { exportName: "named" })()).resolves.toEqual({ kind: "named" });
    await expect(defineLazyPackage(FIXTURE_PACKAGE, { exportName: "missing" })()).rejects.toThrow(
      `Export "missing" was not found in package "${FIXTURE_PACKAGE}".`,
    );
  });

  it("names a package that is not installed instead of surfacing the resolver's error", async () => {
    await expect(defineLazyPackage("resux-package-that-does-not-exist")()).rejects.toThrow(
      'Package "resux-package-that-does-not-exist" is not installed. Run "npm install resux-package-that-does-not-exist" or remove this integration.',
    );
  });

  it("needs a package name", async () => {
    await expect(defineLazyPackage("  ")()).rejects.toThrow("useLazyPackage(name) needs a package name.");
  });
});

function installI18nApp(options: { strategy?: string; route?: string } = {}): void {
  const i18n = {
    defaultLocale: "en",
    fallbackLocale: "en",
    strategy: options.strategy ?? "prefix_except_default",
    locales: [
      { code: "en", name: "English", dir: "ltr" },
      { code: "ar", name: "Arabic", dir: "rtl" },
    ],
    messages: { en: {}, ar: {} },
  };
  const provides: Record<string, unknown> = {};
  (globalThis as Record<string, unknown>).__RESUX_APP__ = {
    provides,
    provide(key: string, value: unknown) {
      provides[key] = value;
    },
    route: { path: options.route ?? "/about", params: {}, query: {} },
    $config: { public: { i18n } },
  };
}

describe("createI18nHeadEntry", () => {
  it("gives the page its locale, direction, canonical URL and one alternate per locale plus x-default", () => {
    installI18nApp({ route: "/ar/about" });

    const head = createI18nHeadEntry("/ar/about", "https://example.com");

    expect(head.htmlAttrs).toEqual({ lang: "ar", dir: "rtl" });
    expect(head.link).toEqual([
      { rel: "canonical", href: "https://example.com/ar/about" },
      { rel: "alternate", hreflang: "en", href: "https://example.com/about" },
      { rel: "alternate", hreflang: "ar", href: "https://example.com/ar/about" },
      { rel: "alternate", hreflang: "x-default", href: "https://example.com/about" },
    ]);
  });

  it("keeps relative hrefs when the project has no origin to resolve against", () => {
    installI18nApp({ route: "/about" });

    const head = createI18nHeadEntry("/about");

    expect(head.htmlAttrs).toEqual({ lang: "en", dir: "ltr" });
    expect(head.link[0]).toEqual({ rel: "canonical", href: "/about" });
  });
});

describe("useSwitchLocalePath", () => {
  it("maps the current route into another locale under the project's strategy", () => {
    installI18nApp({ route: "/about" });
    const switchLocalePath = useSwitchLocalePath();

    expect(switchLocalePath("ar")).toBe("/ar/about");
    // prefix_except_default: the default locale carries no prefix.
    expect(switchLocalePath("en")).toBe("/about");
  });

  it("accepts an explicit route to map instead of the current one", () => {
    installI18nApp({ route: "/about" });
    const switchLocalePath = useSwitchLocalePath();

    expect(switchLocalePath("ar", "/docs/start")).toBe("/ar/docs/start");
  });

  it("prefixes every locale, the default included, under the prefix strategy", () => {
    installI18nApp({ route: "/ar/about", strategy: "prefix" });
    const switchLocalePath = useSwitchLocalePath();

    expect(switchLocalePath("en")).toBe("/en/about");
    expect(switchLocalePath("ar")).toBe("/ar/about");
  });
});
