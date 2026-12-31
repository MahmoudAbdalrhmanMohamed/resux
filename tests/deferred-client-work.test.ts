import { describe, expect, it } from "vitest";
import {
  defineComponent,
  getClientRuntimeBootPlan,
  getClientRuntimeSource,
  renderApp,
  renderDocument,
  type ComponentDefinition,
} from "../src/runtime/index.js";
import {
  createDeferredResumeBootstrapSource,
  createRuntimeResult,
} from "./runtime-result-fixture.js";

function createTestComponent(
  id: string,
  name: string,
  template: ComponentDefinition["template"],
): ComponentDefinition {
  return defineComponent({
    id,
    name,
    file: `${id}.vue`,
    handlers: [],
    script() {
      return {};
    },
    template,
  });
}

function createVueIslandPage(
  id: string,
  islandName: string,
  trigger: string,
  fallback: "none" | "button" | "component" = "none",
) {
  return createTestComponent(id, id, [{
      type: "element",
      tag: "VueIsland",
      attrs: [
        { kind: "static", name: "name", value: islandName },
        { kind: "static", name: "trigger", value: trigger },
      ],
      events: [],
      children: fallback === "button"
        ? [{
            type: "element",
            tag: "button",
            attrs: [],
            events: [],
            children: [{ type: "text", value: "Open menu" }],
          }]
        : fallback === "component"
          ? [{
              type: "element",
              tag: "FallbackCard",
              attrs: [],
              events: [],
              children: [],
            }]
          : [],
    }],
  );
}

async function renderVueIslandTestPage(
  page: Parameters<typeof renderApp>[0]["page"],
  islandName: string,
  components?: Parameters<typeof renderApp>[0]["components"],
) {
  return renderApp({
    page,
    route: { path: "/", params: {}, query: {} },
    ...(components ? { components } : {}),
    vueIslands: {
      [islandName]: `/__resux/vue-islands/${islandName.toLowerCase()}.mjs`,
    },
  });
}

function expectEagerClientRuntime(result: ReturnType<typeof createRuntimeResult>): void {
  expect(getClientRuntimeBootPlan(result).mode).toBe("eager");
  expect(renderDocument(result)).toContain('src="/__resux/runtime-client.mjs"');
}

// A managed image the build marked lazy carries a placeholder, a fallback, or a custom root margin, so the browser
// cannot load it alone and the runtime has to do it - but not with the document. It used to force the eager boot: every
// page with one lazy image fetched the whole runtime chunk before any interaction, which on a store that shows a picture
// on every page meant the runtime on every page. The bootstrap watches these now and loads the runtime when one
// approaches the viewport, so the page ships the bootstrap and nothing else until a picture is about to be seen.
describe("managed media that loads later", () => {
  it("defers a lazy managed image instead of booting the runtime with the document", () => {
    const lazy = createRuntimeResult(
      '<img data-resux-media="img" data-resux-img="idle" data-rx-lazy-image="true" data-rx-lazy-src="/a.jpg" data-src="/a.jpg">',
    );
    expect(getClientRuntimeBootPlan(lazy).mode).toBe("interaction");
    const document = renderDocument(lazy);
    expect(document).not.toContain('src="/__resux/runtime-client.mjs"');
    expect(document).toContain("__rxBoot");
    // The scheduler has to survive the plain bootstrap: a page whose only client work is a picture has no deferred
    // enhancements or islands, so it ships the trimmed source, and if the trim took the observer with it the image
    // would never load at all. The invocation is asserted with its parentheses, not the bare name: the function's own
    // definition satisfies a bare name, so that assertion passes with the call deleted and the feature disabled.
    expect(document).toMatch(/^__rxScheduleLazyMedia\(\);$/m);
  });

  it("defers a lazy managed video the same way", () => {
    const lazy = createRuntimeResult(
      '<video data-resux-media="video" data-resux-video="idle" data-rx-lazy-video="true" data-rx-lazy-src="/a.mp4"></video>',
    );
    expect(getClientRuntimeBootPlan(lazy).mode).toBe("interaction");
  });

  it("still boots eagerly for the immediate form of managed media", () => {
    expectEagerClientRuntime(createRuntimeResult('<img data-resux-media="img" data-resux-img="loading">'));
    expectEagerClientRuntime(createRuntimeResult('<video data-resux-media="video" data-resux-video="loading"></video>'));
  });

  it("ships the observer that loads the runtime when a lazy image approaches", async () => {
    const bootstrap = createDeferredResumeBootstrapSource();
    expect(bootstrap).toContain("data-rx-lazy-image");
    expect(bootstrap).toContain("data-rx-lazy-video");
    expect(bootstrap).toContain("data-rx-lazy-root-margin");
    expect(bootstrap).toMatch(/^__rxScheduleLazyMedia\(\);$/m);
  });

  // The deferral must never be able to leave an image unloaded. Without the observer API, or with one that refuses the
  // options an element carries, the runtime comes now instead: the old behaviour, chosen deliberately, rather than a
  // blank picture where the eager boot used to show one.
  it("falls back to loading the runtime when the observer is missing or refuses the options", () => {
    const bootstrap = createDeferredResumeBootstrapSource();
    expect(bootstrap).toContain('if(typeof IntersectionObserver!=="function"){load();return;}');
    expect(bootstrap).toContain("}catch(error){load();return;}");
  });
});

describe("demand-driven client work", () => {
  it("renders Vue island trigger metadata without importing its client module on the server", async () => {
    const page = createVueIslandPage("page", "Chart", "visible");

    const result = await renderVueIslandTestPage(page, "Chart");

    expect(result.html).toContain('data-rx-vue-island="Chart"');
    expect(result.html).toContain('data-rx-vue-trigger="visible"');
    expect(getClientRuntimeBootPlan(result).mode).toBe("interaction");
  });

  it("renders interaction Vue islands with a reachable SSR fallback and rejects empty interaction boundaries", async () => {
    const withFallback = createVueIslandPage(
      "interaction-page",
      "Menu",
      "interaction",
      "button",
    );

    const rendered = await renderVueIslandTestPage(withFallback, "Menu");
    expect(rendered.html).toContain("<button>Open menu</button>");
    expect(rendered.html).toContain('data-rx-vue-trigger="interaction"');

    const withoutFallback = createVueIslandPage(
      "empty-interaction-page",
      "Menu",
      "interaction",
    );
    await expect(
      renderVueIslandTestPage(withoutFallback, "Menu"),
    ).rejects.toThrow("requires server-rendered fallback children");
  });

  it("renders Vue island component fallbacks through the async renderer", async () => {
    const fallbackCard = createTestComponent(
      "fallback-card",
      "FallbackCard",
      [{
        type: "element",
        tag: "strong",
        attrs: [],
        events: [],
        children: [{ type: "text", value: "Ready to interact" }],
      }],
    );
    const page = createVueIslandPage(
      "component-fallback-page",
      "Menu",
      "interaction",
      "component",
    );

    const rendered = await renderVueIslandTestPage(
      page,
      "Menu",
      { FallbackCard: fallbackCard },
    );

    expect(rendered.html).toContain("<strong>Ready to interact</strong>");
    expect(rendered.html).toContain('data-rx-vue-trigger="interaction"');
  });

  it("defers default-visible client enhancements instead of eagerly booting", () => {
    const result = createRuntimeResult(
      '<section data-resux-enhancement="chart" data-resux-trigger="visible"></section>',
    );

    expect(getClientRuntimeBootPlan(result)).toEqual({
      mode: "interaction",
      eventNames: [],
      deferEnhancements: true,
      deferVueIslands: false,
    });

    const document = renderDocument(result);
    expect(document).not.toContain('src="/__resux/runtime-client.mjs"');
    expect(document).toContain('"d":true');
    expect(document).toContain("const __rxDeferEnhancements=__rxBoot.d");
  });

  it("keeps immediate enhancements eager", () => {
    const result = createRuntimeResult(
      '<section data-resux-enhancement="editor" data-resux-trigger="immediate"></section>',
    );

    expectEagerClientRuntime(result);
  });

  it("defers explicitly scheduled Vue islands but preserves immediate compatibility", () => {
    const visible = createRuntimeResult(
      '<div data-rx-vue-island="Chart" data-rx-vue-trigger="visible" data-rx-vue-props="{}"></div>',
    );
    expect(getClientRuntimeBootPlan(visible)).toEqual({
      mode: "interaction",
      eventNames: [],
      deferEnhancements: false,
      deferVueIslands: true,
    });

    const immediate = createRuntimeResult(
      '<div data-rx-vue-island="Editor" data-rx-vue-trigger="immediate" data-rx-vue-props="{}"></div>',
    );
    expect(getClientRuntimeBootPlan(immediate).mode).toBe("eager");
  });

  it("supports visible, interaction, idle, page-load, and manual deferred triggers in the bootstrap", () => {
    const source = createDeferredResumeBootstrapSource();

    expect(source).toContain('document.querySelectorAll("[data-resux-enhancement], [use-client-enhancement]")');
    expect(source).toContain('document.querySelectorAll("[data-rx-vue-island]")');
    expect(source).toContain('trigger==="visible"');
    expect(source).toContain('trigger==="interaction"');
    expect(source).toContain('trigger==="idle"');
    expect(source).toContain('trigger==="page-load"');
    expect(source).toContain('trigger==="manual"');
    expect(source).toContain("IntersectionObserver");
    expect(source).toContain("requestIdleCallback");
    expect(source).toContain("__rxActivateTarget(target)");
    expect(source).toContain("fire(__rxCaptureInteraction(target,event))");
    expect(source).toContain("__rxReplayInteraction(target,queuedInteraction)");
    expect(source).toContain('event.type==="click" && event.cancelable');
    expect(source).toContain("target.isConnected");
    expect(source).toContain("window.setTimeout(()=>{");
  });

  it("does not let manual work accidentally pull the full runtime into initial load", () => {
    const result = createRuntimeResult(
      '<section data-resux-enhancement="map" data-resux-trigger="manual"></section>',
    );

    const document = renderDocument(result);
    expect(getClientRuntimeBootPlan(result).mode).toBe("interaction");
    expect(document).not.toContain('src="/__resux/runtime-client.mjs"');
    expect(document).toContain("__RESUX_ACTIVATE_DEFERRED__");
  });

  it("keeps oversized event sets off the bounded inline bootstrap", () => {
    const eventAttributes = Array.from(
      { length: 33 },
      (_, index) => `data-rx-on-event${index}="s0:c0:h${index}"`,
    ).join(" ");
    const result = createRuntimeResult(`<button ${eventAttributes}>Many events</button>`);

    expectEagerClientRuntime(result);
  });

  it("guards in-flight Vue island imports and exposes runtime activation for manual targets", () => {
    const runtime = getClientRuntimeSource();

    expect(runtime).toContain("const mountingVueIslands = new Map()");
    expect(runtime).toContain("token.cancelled || !el.isConnected");
    expect(runtime).toContain("token.cancelled = true");
    expect(runtime).toContain("__RESUX_ACTIVATE_DEFERRED_TARGET__");
    expect(runtime).toContain("__RESUX_ACTIVATE_DEFERRED__");
  });
});
