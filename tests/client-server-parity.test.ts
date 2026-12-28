import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "resuxjs/runtime";
import { defineComponent, renderApp } from "resuxjs/runtime";
import { buildLocalePath, normalizeI18nRuntimeConfig, RESUX_I18N_STRATEGIES } from "../src/i18n/shared.js";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";
import {
  IMAGE_PROVIDER_NAMES,
  LOCALE_PATH_INPUTS,
  LOCALE_PATH_TARGETS,
  PARITY_SURFACES,
  imageProviderCaseCount,
  localePathCaseCount,
} from "./helpers/parity-cases.js";

// The client runtime re-implements rules the server owns. Every copy of a rule is a place the two can disagree, and
// both disagreements found so far - an uppercase locale prefix and an uppercase image provider name - were found by
// reading two files, not by a check. These tests are the check: the cases come from the generator in
// tests/helpers/parity-cases.ts, which derives its strategies from RESUX_I18N_STRATEGIES, and the comparison runs the
// real client function out of the built runtime against the real server function.

function i18nConfig(strategy: (typeof RESUX_I18N_STRATEGIES)[number]) {
  return normalizeI18nRuntimeConfig({
    defaultLocale: "en",
    fallbackLocale: "en",
    strategy,
    locales: [
      { code: "en", name: "English", dir: "ltr" },
      { code: "ar", name: "العربية", dir: "rtl" },
    ],
    messages: { en: {}, ar: {} },
  })!;
}

describe("client and server agree on every rule the client re-implements", () => {
  it("builds the same locale path for every strategy, input shape and target", async () => {
    const cases: Array<{ strategy: string; input: string; shape: string; target: string; server: string }> = [];
    for (const strategy of RESUX_I18N_STRATEGIES) {
      const resolved = i18nConfig(strategy);
      for (const { input, shape } of LOCALE_PATH_INPUTS) {
        for (const target of LOCALE_PATH_TARGETS) {
          cases.push({ strategy, input, shape, target, server: buildLocalePath(input, target, resolved) });
        }
      }
    }
    expect(cases.length).toBe(localePathCaseCount());

    const probe = await runClientEngineProbe(`
      const configs = ${JSON.stringify(Object.fromEntries(RESUX_I18N_STRATEGIES.map((s) => [s, i18nConfig(s)])))};
      const cases = ${JSON.stringify(cases)};
      for (const item of cases) {
        const client = buildClientLocalePath(item.input, item.target, configs[item.strategy]);
        t(item.strategy + " " + JSON.stringify(item.input) + " (" + item.shape + ") -> " + item.target, client === item.server, "client " + client + " vs server " + item.server);
      }
    `);
    expectAllPass(probe);
    expect(probe.length).toBe(cases.length);
  });

  it("builds the same image URL for every provider name shape", async () => {
    const providers = { cdn: { baseURL: "https://img.example.com/{src}?w={width}&q={quality}&f={format}" } };
    const server = async (provider: string | undefined) => {
      const page = defineComponent({
        id: "m-parity-image",
        name: "ParityImagePage",
        file: "ParityImagePage.vue",
        handlers: [],
        async script(ctx) {
          const buildImage = ctx.useResuxImage();
          return { url: buildImage("/hero.jpg", { provider, width: 640 }) };
        },
        template: [{ type: "interpolation", expression: "url", bindingId: "b0" }],
      });
      const result = await renderApp({
        page,
        route: { path: "/gallery", params: {}, query: {} },
        runtimeConfig: { public: { image: { quality: 78, format: "webp", providers, provider: "cdn" } } },
      });
      // The rendered HTML escapes the URL's separators; the client returns the URL itself, so the two are compared
      // after the escaping the renderer applies, not before it.
      return result.html.replace(/<[^>]+>/g, "").replaceAll("&amp;", "&");
    };

    const cases: Array<{ name?: string; shape: string; server: string }> = [];
    for (const { name, shape } of IMAGE_PROVIDER_NAMES) {
      cases.push({ name, shape, server: await server(name) });
    }
    expect(cases.length).toBe(imageProviderCaseCount());

    const probe = await runClientEngineProbe(`
      const providers = ${JSON.stringify(providers)};
      const cases = ${JSON.stringify(cases)};
      const build = createClientImageBuilder("/gallery", { public: { image: { quality: 78, format: "webp", providers, provider: "cdn" } } });
      for (const item of cases) {
        const client = build("/hero.jpg", { provider: item.name, width: 640 });
        t("provider " + JSON.stringify(item.name) + " (" + item.shape + ")", client === item.server, "client " + client + " vs server " + item.server);
      }
    `);
    expectAllPass(probe);
    expect(probe.length).toBe(cases.length);
  });

  it("declares every copied rule, and each declared function is really in the client runtime", () => {
    const source = getClientRuntimeSource();
    expect(PARITY_SURFACES.length).toBeGreaterThan(0);
    for (const surface of PARITY_SURFACES) {
      expect(source, `${surface.clientFunction} is declared as a parity surface`).toContain(`function ${surface.clientFunction}(`);
      expect(surface.caseCount(), `${surface.clientFunction} generates cases`).toBeGreaterThan(0);
    }
  });
});
