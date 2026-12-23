import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, type ComponentDefinition } from "resuxjs/runtime";
import { getResumeBootstrapSource } from "../src/runtime/resume.js";
import { writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

// resumeAtLoad is the only switch that resumes a page's scopes at load instead of on first interaction.
// The other resumeAtLoad test asserts the bootstrap source contains certain strings, which proves the code
// says something, not that a page resumes. These tests load a page, do nothing, and read the DOM.
//
// The bootstrap has to run from a real module file: its load path is a dynamic import, and dynamic import
// inside `new Function` fails in this environment with "A dynamic import callback was not specified",
// which would make every case here fail for a reason that has nothing to do with the page.

// Each load gets its own sink, assigned to the global inside loadPage. This file used to keep one module-level array
// for every test, which a page from an earlier test could still push into: a late mount then landed in the array the
// next test asserted on and read as "this page mounted". tests/resume-at-load-scopes-and-ordering.test.ts already
// captures the sink at import for the same reason.

// Every load gets its own binding id. The fixture used `b1` for every page, and a stale patch from an earlier test -
// one whose second resume completed after loadPage had swapped the document - matched the next document's node by that
// id and wrote into it. Nothing in a browser can do that, so the id has to be per-load or the negative cases measure
// the harness instead of the page.
let loadCounter = 0;

function templateWithBinding(bindingId: string) {
  return [{
  type: "element",
  tag: "main",
  attrs: [],
  events: [],
  children: [
    { type: "interpolation", expression: "label.value", bindingId },
    {
      type: "element",
      tag: "button",
      attrs: [{ kind: "static", name: "id", value: "probe" }],
      events: [{ name: "click", handler: "probe", modifiers: [] }],
      children: [{ type: "text", value: "Probe" }],
    },
  ],
  }];
}

function appShell(): ComponentDefinition {
  return defineComponent({
    id: "app",
    name: "App",
    file: "app.vue",
    handlers: [],
    async script() {
      return {};
    },
    template: [{ type: "element", tag: "ResuxPage", attrs: [], events: [], children: [] }] as never,
  });
}

// The server knows only what it can render. The browser module below reads a browser-only value in
// onMounted, which is the shape the store's cart page uses.
function cartPage(bindingId: string): ComponentDefinition {
  return defineComponent({
    id: "cart-page",
    name: "CartPage",
    file: "cart.vue",
    handlers: ["probe"],
    async script(ctx) {
      return { label: ctx.ref("server-value"), probe() {} };
    },
    template: templateWithBinding(bindingId) as never,
  });
}

// Belt and braces, not a queue-empty detector: five macrotask turns run whatever the queue holds. The gates are consulted
// and the mounts complete inside the awaited imports above, so nothing here is load-bearing - it only catches work that
// path leaves behind.
async function settle() {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for the page to patch.");
}

type Loaded = {
  window: Window;
  click: (selector: string) => void;
  label: () => string;
  /** Every answer the client got when it asked the document for the resume-at-load marker. */
  markerQueries: Array<Element | null>;
  /** Every lookup of the bootstrap data block, which is what makes the module keep its hands off. */
  bootDataQueries: Array<Element | null>;
  /** What this page's client mounted, and only this page's: the sink the fixture below captured at import. */
  mounted: string[];
};

// Loads the page the way a browser does: server markup in the document, the payload on the global, the
// runtime module imported, then the inline bootstrap the server emits. Nothing here clicks anything.
async function loadPage(pageMeta: Record<string, unknown> | undefined, options: { stripMarker?: boolean; inlineBootstrap?: boolean; bootDataBlock?: boolean } = {}): Promise<Loaded> {
  const bindingId = `b1_${++loadCounter}`;
  const mounted: string[] = [];
  (globalThis as Record<string, unknown>).__RESUX_TEST_MOUNTED__ = mounted;
  const tempDir = path.join(os.tmpdir(), `resux-resume-at-load-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const runtimeUrl = `${pathToFileURL(runtimeFile).href}?test=${Date.now()}`;
  await writeClientRuntimeModule(runtimeFile);

  const moduleFile = path.join(tempDir, "cart-page.mjs");
  await writeFile(
    moduleFile,
    `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
// Captured at import: a page that mounts after the next test has replaced the global still pushes into its own sink.
const sink = globalThis.__RESUX_TEST_MOUNTED__;
const script = async function (ctx) {
  const label = ctx.ref("server-value");
  ctx.onMounted(() => {
    sink.push("mounted");
    label.value = "mounted-value";
  });
  return { label, probe() {} };
};
const template = ${JSON.stringify(templateWithBinding(bindingId))};
export default createClientComponent({ id: "cart-page", name: "CartPage", file: "cart.vue", handlers: ["probe"], script, template });
`,
    "utf8",
  );
  const appFile = path.join(tempDir, "app.mjs");
  await writeFile(
    appFile,
    `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const template = [{ type: "element", tag: "ResuxPage", attrs: [], events: [], children: [] }];
export default createClientComponent({ id: "app", name: "App", file: "app.vue", handlers: [], script: async function () { return {}; }, template });
`,
    "utf8",
  );
  const modules = { app: pathToFileURL(appFile).href, "cart-page": pathToFileURL(moduleFile).href };

  const rendered = await renderApp({
    app: appShell(),
    page: cartPage(bindingId),
    pageMeta,
    route: { path: "/cart", params: {}, query: {} },
    components: { CartPage: cartPage(bindingId) },
    modules,
  });
  const html = options.stripMarker
    ? rendered.html.replace(' data-rx-resume-at-load="true"', "")
    : rendered.html;
  if (options.stripMarker && html.includes("data-rx-resume-at-load")) {
    // Without this, a strip that stopped matching the markup would turn this case into the positive one and the
    // failure would read as "a page without the marker still mounted", which is a different claim entirely.
    throw new Error("the resume marker was still in the markup after stripping it, so this case is not testing what it says");
  }

  const window = new Window({ url: "http://localhost/cart" });
  window.document.body.innerHTML = `<div id="__resux">${html}</div>`;
  // Both paths that can resume ask the document for this marker before deciding, so recording the answers records the
  // decision itself. That is a signal, where a sleep only says the page had not done anything yet: a sleep can pass
  // because the machine was slow and fail because it was fast.
  const markerQueries: Array<Element | null> = [];
  const bootDataQueries: Array<Element | null> = [];
  const getElementById = window.document.getElementById.bind(window.document);
  window.document.getElementById = ((id: string) => {
    const found = getElementById(id);
    if (id === "__rxb") bootDataQueries.push(found);
    return found;
  }) as typeof window.document.getElementById;
  const querySelector = window.document.querySelector.bind(window.document);
  window.document.querySelector = ((selector: string) => {
    const found = querySelector(selector);
    if (String(selector).includes("data-rx-resume-at-load")) markerQueries.push(found);
    return found;
  }) as typeof window.document.querySelector;
  Object.assign(globalThis, {
    document: window.document,
    window,
    location: window.location,
    history: window.history,
    scrollTo: () => undefined,
    __RESUX__: rendered.payload,
    __RESUX_INSTALLED__: false,
    __RESUX_GLOBAL_STATE_REFS__: new Map(),
    __RESUX_GLOBAL_STATE_SNAPSHOTS__: new Map(),
  });
  // The bootstrap's data block has to be in the document before the module runs: the module reads it at import.
  if (options.bootDataBlock) {
    const block = window.document.createElement("script");
    block.type = "application/json";
    block.id = "__rxb";
    block.textContent = JSON.stringify({ e: ["click"], r: runtimeUrl, d: false, v: false });
    window.document.body.appendChild(block);
  }
  await import(runtimeUrl);

  // A page that boots eagerly (lazy media, teleports) or that has no resumable event gets no inline bootstrap at
  // all: the runtime module above is the only client code that runs. That is the shape the store's cart page has.
  if (options.inlineBootstrap !== false) {
    const bootstrapFile = path.join(tempDir, "bootstrap.mjs");
    await writeFile(bootstrapFile, getResumeBootstrapSource({ eventNames: ["click"], runtimeSrc: runtimeUrl }), "utf8");
    await import(`${pathToFileURL(bootstrapFile).href}?t=${Date.now()}`);
  }

  const label = () => {
    const span = window.document.querySelector("[data-rx-text]");
    return span ? (span.textContent ?? "") : "";
  };
  const click = (selector: string) => {
    const target = window.document.querySelector(selector);
    if (!target) throw new Error(`no ${selector} to click`);
    target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
  };
  return { window, click, label, markerQueries, bootDataQueries, mounted };
}

describe("resumeAtLoad resumes the page's scopes at load", () => {
  it("renders the browser-only value with no interaction when the page opted in", async () => {
    const renderId = `render_${++loadCounter}`;
    const rendered = await renderApp({
      app: appShell(),
      page: cartPage(renderId),
      pageMeta: { resumeAtLoad: true },
      route: { path: "/cart", params: {}, query: {} },
      components: { CartPage: cartPage(renderId) },
    });
    // The switch has to reach the markup, or nothing downstream can find it.
    expect(rendered.html).toContain('data-rx-resume-at-load="true"');
    expect(rendered.html).toContain("data-rx-page");

    const page = await loadPage({ resumeAtLoad: true });
    await waitFor(() => page.label() === "mounted-value");
    expect(page.mounted).toEqual(["mounted"]);
    expect(page.label()).toBe("mounted-value");
  }, 30000);

  it("stays on the server value until an interaction when the page did not opt in", async () => {
    // Default off in the markup itself, not only in the client: a page that never declares the flag must not
    // carry the marker at all.
    const renderId = `render_${++loadCounter}`;
    const rendered = await renderApp({
      app: appShell(),
      page: cartPage(renderId),
      route: { path: "/cart", params: {}, query: {} },
      components: { CartPage: cartPage(renderId) },
    });
    expect(rendered.html).not.toContain("data-rx-resume-at-load");
    // And the gated bootstrap text must not leak into a page that did not opt in: it keeps the 1.8.7 script.
    expect(rendered.html).not.toContain("DOMContentLoaded");

    const page = await loadPage(undefined);
    expect(page.markerQueries.length).toBeGreaterThan(0);
    expect(page.markerQueries.every((found) => found === null)).toBe(true);
    expect(page.mounted).toEqual([]);
    expect(page.label()).toBe("server-value");

    page.click("#probe");
    await waitFor(() => page.label() === "mounted-value");
    expect(page.mounted).toEqual(["mounted"]);
  }, 30000);

  it("stays unpatched when the page root loses the marker, so the positive case can fail", async () => {
    const page = await loadPage({ resumeAtLoad: true }, { stripMarker: true });
    // The payload still says resumeAtLoad, and only the marker is gone. Every consultation of it answered null, which
    // is the gate declining; nothing is left that could patch this page.
    expect(page.markerQueries.length).toBeGreaterThan(0);
    expect(page.markerQueries.every((found) => found === null)).toBe(true);
    expect(page.mounted).toEqual([]);
    expect(page.label()).toBe("server-value");
  }, 30000);
});

describe("resumeAtLoad works when the page has no inline bootstrap", () => {
  it("resumes the page's scopes from the runtime module alone, with no interaction", async () => {
    const page = await loadPage({ resumeAtLoad: true }, { inlineBootstrap: false });
    await waitFor(() => page.label() === "mounted-value");
    expect(page.mounted).toEqual(["mounted"]);
    expect(page.label()).toBe("mounted-value");
  }, 30000);

  it("does not resume a page that did not opt in", async () => {
    const page = await loadPage(undefined, { inlineBootstrap: false });
    // The module asks the document for the marker before it decides. Waiting for that answer is the decision itself;
    // a sleep only says the page had not done anything yet.
    await waitFor(() => page.markerQueries.length > 0);
    await settle();
    expect(page.mounted).toEqual([]);
    expect(page.label()).toBe("server-value");
  }, 30000);

  it("does not resume twice when the inline bootstrap is present", async () => {
    const page = await loadPage({ resumeAtLoad: true });
    await waitFor(() => page.label() === "mounted-value");
    // A second resume would come from the module path resolving after the bootstrap already resumed. The marker query
    // records that path's decision, and settle drains whatever it still has in flight.
    await waitFor(() => page.markerQueries.length > 0);
    await settle();
    expect(page.mounted).toEqual(["mounted"]);
  }, 30000);
});

describe("the inline bootstrap keeps ownership when it exists", () => {
  it("does not resume from the module when the bootstrap data block is present", async () => {
    // The discriminator is the presence of the __rxb block. Removing it would let both paths resume, and the
    // in-flight dedupe can hide that, so this asserts the module stayed out of the way before the bootstrap ran.
    const page = await loadPage({ resumeAtLoad: true }, { inlineBootstrap: false, bootDataBlock: true });
    // The module reads the data block and keeps out. Waiting for that read is the decision, not a guess about timing.
    await waitFor(() => page.bootDataQueries.length > 0);
    await settle();
    expect(page.mounted).toEqual([]);
    expect(page.label()).toBe("server-value");
  }, 30000);
});

describe("each load owns its own DOM keys", () => {
  it("gives every load its own binding id, so a stale patch cannot match the next document", async () => {
    // This is the mechanism the negative cases depend on: a patch left in flight by an earlier load selects on the
    // scope and binding id, and a shared id made it match the next document's node exactly.
    const first = await loadPage({ resumeAtLoad: true });
    const second = await loadPage({ resumeAtLoad: true });
    const firstKey = first.window.document.querySelector("[data-rx-text]")?.getAttribute("data-rx-text");
    const secondKey = second.window.document.querySelector("[data-rx-text]")?.getAttribute("data-rx-text");
    expect(firstKey).toBeTruthy();
    expect(secondKey).toBeTruthy();
    expect(secondKey).not.toBe(firstKey);
  }, 30000);
});
