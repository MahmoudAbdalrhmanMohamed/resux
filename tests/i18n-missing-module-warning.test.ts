import { describe, expect, it, vi } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// useI18n without the i18n module registered returns defaults that look like broken
// i18n: the locale never changes, t() returns the key and setLocale() does nothing.
// The warning has to fire once, name the module, and stay quiet when it is registered.

describe("client runtime i18n module warning", () => {
  it("warns once when the i18n module is not registered", async () => {
    const results = await runClientEngineProbe(`
      const warnings = [];
      const original = console.warn;
      console.warn = (...args) => warnings.push(args.join(" "));
      globalThis.__RESUX__ = { route: { path: "/", params: {}, query: {} }, scopes: {}, globalState: {}, modules: {}, config: { public: {} } };
      const first = useClientI18n();
      const second = useClientI18n();
      console.warn = original;
      t("warns exactly once", warnings.length === 1, warnings.length);
      t("names the module to add", (warnings[0] || "").includes("resuxjs/i18n"), warnings[0]);
      t("still returns a usable fallback", first.t("hello") === "hello", first.t("hello"));
      t("fallback locale is the default", first.locale.value === "en", first.locale.value);
    `);
    expectAllPass(results);
  });

  it("stays quiet when the i18n module is registered", async () => {
    const results = await runClientEngineProbe(`
      const warnings = [];
      const original = console.warn;
      console.warn = (...args) => warnings.push(args.join(" "));
      globalThis.__RESUX__ = {
        route: { path: "/", params: {}, query: {} },
        scopes: {}, globalState: {}, modules: {},
        config: { public: { i18n: {
          locales: [{ code: "en" }, { code: "ar", dir: "rtl" }], defaultLocale: "en", fallbackLocale: "en",
          messages: { en: { hello: "Hello" }, ar: { hello: "Marhaba" } }
        } } }
      };
      const i18n = useClientI18n();
      console.warn = original;
      t("no warning", warnings.length === 0, warnings.join(" | "));
      t("translates", i18n.t("hello") === "Hello", i18n.t("hello"));
    `);
    expectAllPass(results);
  });
});

const ROUTE = { path: "/", params: {}, query: {} };
const MESSAGES = { en: { hello: "Hello" }, ar: { hello: "Marhaba" } };
const LOCALES = [{ code: "en", dir: "ltr" }, { code: "ar", dir: "rtl" }];

async function serverContext(publicConfig: Record<string, unknown>) {
  vi.resetModules();
  const mod = await import("../src/runtime/index.js");
  const runtimeConfig = { public: publicConfig };
  const app = {
    route: ROUTE,
    payload: {} as never,
    $config: runtimeConfig,
    provides: {} as Record<string, unknown>,
    provide(key: string, value: unknown) {
      (this.provides as Record<string, unknown>)[key] = value;
    },
  };
  const context = mod.createServerSetupContext(ROUTE, {}, {}, {}, [], app as never, runtimeConfig as never);
  return { mod, context };
}

describe("server i18n module warning", () => {
  it("warns once per process when the module is not registered", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { context } = await serverContext({});
      const first = context.useI18n();
      const second = context.useI18n();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("resuxjs/i18n");
      // The fallback is still returned, unchanged: the warning explains it, it does not change behaviour.
      expect(first.t("hello")).toBe("hello");
      expect(second.t("hello")).toBe("hello");
    } finally {
      warn.mockRestore();
    }
  });

  it("stays quiet when the module is registered", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { context } = await serverContext({
        i18n: { defaultLocale: "en", fallbackLocale: "en", strategy: "no_prefix", locales: LOCALES, messages: MESSAGES },
      });
      expect(context.useI18n().t("hello")).toBe("Hello");
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
