import { describe, expect, it } from "vitest";
import {
  getClientRuntimeBootPlan,
  renderDocument,
  shouldLoadClientRuntime,
} from "../src/runtime/index.js";
import { createRuntimeResult } from "./runtime-result-fixture.js";

describe("resume-first document boot", () => {
  it("emits no executable client payload or runtime for a static document", () => {
    const result = createRuntimeResult("<main><h1>Static</h1><a href=\"/docs\">Docs</a></main>");

    expect(shouldLoadClientRuntime(result)).toBe(false);

    const document = renderDocument(result);
    expect(document).not.toContain("window.__RESUX__=");
    expect(document).not.toContain("/__resux/runtime-client.mjs");
    expect(document).toContain('<a href="/docs">Docs</a>');
  });

  it("keeps inert disabled Teleports on the zero-JS path", () => {
    const source = (
      metadata: { disabled: boolean; bindings: Record<string, string>; html: string },
      children = "",
    ) =>
      "<!--resux-teleport-source:"
      + encodeURIComponent(JSON.stringify({ to: "#teleports", defer: false, ...metadata })).replaceAll("-", "%2D")
      + "-->" + children + "<!--resux-teleport-end-->";

    const inert = source(
      { disabled: true, bindings: {}, html: '<span id="static-teleport">Static</span>' },
      '<span id="static-teleport">Static</span>',
    );
    const inertResult = createRuntimeResult("<main>" + inert + "</main>");
    expect(getClientRuntimeBootPlan(inertResult).mode).toBe("none");
    expect(shouldLoadClientRuntime(inertResult)).toBe(false);
    expect(renderDocument(inertResult)).not.toContain("window.__RESUX__=");

    const dynamicDisabled = createRuntimeResult(source({
      disabled: true,
      bindings: { b0: "s0:b0" },
      html: '<span data-rx-text="s0:b0">Dynamic</span>',
    }));
    expect(getClientRuntimeBootPlan(dynamicDisabled).mode).toBe("eager");

    const active = source({
      disabled: false,
      bindings: {},
      html: '<span id="active-teleport">Active</span>',
    });
    expect(getClientRuntimeBootPlan(createRuntimeResult(active)).mode).toBe("eager");

    const nestedActive = source(
      { disabled: true, bindings: {}, html: active },
      active,
    );
    expect(getClientRuntimeBootPlan(createRuntimeResult(nestedActive)).mode).toBe("eager");
  });

  it("defers event-only pages until their first resumable interaction", () => {
    const result = createRuntimeResult(
      '<button data-rx-on-click="s0:c0:increment">Increment</button>',
      {
        scopes: {
          s0: {
            id: "s0",
            moduleId: "c0",
            state: { count: 0 },
            asyncData: {},
          },
        },
        modules: { c0: "/__resux/handlers/c0.mjs" },
      },
    );

    expect(shouldLoadClientRuntime(result)).toBe(true);
    expect(getClientRuntimeBootPlan(result)).toEqual({
      mode: "interaction",
      eventNames: ["click"],
      deferEnhancements: false,
      deferVueIslands: false,
    });

    const document = renderDocument(result);
    expect(document).toContain('<script type="application/json" id="__rx_payload">');
    expect(document).toContain('"e":["click"]');
    expect(document).not.toContain('src="/__resux/runtime-client.mjs"');
    expect(document).toContain("const __rxEvents=__rxBoot.e;");
    expect(document).toContain("const request=__rxRuntimeRequest();");
    expect(document).toContain("import(request)");
  });

  it("keeps startup behavior for pending async data and client support modules", () => {
    const pending = createRuntimeResult("<main>Loading</main>", {
      scopes: {
        s0: {
          id: "s0",
          moduleId: "c0",
          state: {},
          asyncData: {
            profile: {
              value: null,
              pending: true,
              error: null,
            },
          },
        },
      },
    });
    expect(shouldLoadClientRuntime(pending)).toBe(true);
    expect(getClientRuntimeBootPlan(pending).mode).toBe("eager");

    const plugin = createRuntimeResult("<main>Plugin</main>", {
      plugins: [{
        id: "p0",
        file: "plugins/app.client.ts",
        mode: "client",
        src: "/__resux/plugins/p0.mjs",
      }],
    });
    expect(shouldLoadClientRuntime(plugin)).toBe(true);
    expect(getClientRuntimeBootPlan(plugin).mode).toBe("eager");
  });

  it("keeps islands, enhancements, and managed media on the client path", () => {
    expect(shouldLoadClientRuntime(createRuntimeResult(
      '<div data-rx-vue-island="Chart"></div>',
    ))).toBe(true);

    expect(shouldLoadClientRuntime(createRuntimeResult(
      '<section data-resux-enhancement="map"></section>',
    ))).toBe(true);

    expect(shouldLoadClientRuntime(createRuntimeResult(
      '<img data-rx-lazy-image="true" data-rx-lazy-src="/hero.webp">',
    ))).toBe(true);

    expect(shouldLoadClientRuntime(createRuntimeResult(
      '<img data-resux-img="loading" data-rx-fallback-src="/fallback.webp" src="/hero.webp">',
    ))).toBe(true);
  });

  it("does not treat documentation text as client-work attributes or events", () => {
    const result = createRuntimeResult(
      "<main><code>data-rx-vue-island</code><p>data-rx-video-controls</p><pre>data-rx-on-click=</pre></main>",
    );

    expect(getClientRuntimeBootPlan(result)).toEqual({
      mode: "none",
      eventNames: [],
      deferEnhancements: false,
      deferVueIslands: false,
    });
  });

  it("boots only client middleware selected by the current route", () => {
    const namedClient = {
      id: "named-client",
      name: "auth",
      file: "middleware/auth.client.ts",
      global: false,
      mode: "client" as const,
      src: "/__resux/middleware/auth.mjs",
    };
    const globalClient = {
      id: "global-client",
      name: "analytics",
      file: "middleware/analytics.client.ts",
      global: true,
      mode: "client" as const,
      src: "/__resux/middleware/analytics.mjs",
    };

    expect(getClientRuntimeBootPlan(createRuntimeResult("<main>Public</main>", {
      middleware: [namedClient],
      pageMeta: {},
    })).mode).toBe("none");

    expect(getClientRuntimeBootPlan(createRuntimeResult("<main>Private</main>", {
      middleware: [namedClient],
      pageMeta: { middleware: "auth" },
    })).mode).toBe("eager");

    expect(getClientRuntimeBootPlan(createRuntimeResult("<main>Global</main>", {
      middleware: [globalClient],
      pageMeta: {},
    })).mode).toBe("eager");
  });
});
