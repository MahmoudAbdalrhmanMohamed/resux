import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, type ComponentDefinition } from "resuxjs/runtime";
import { getResumeBootstrapSource } from "../src/runtime/resume.js";
import { waitForCondition, writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

// resume-at-load-behaviour.test.ts proves the switch resumes one page scope. The docs talk about scopes
// generally, so these cases prove it resumes more than one, and that the resume is the window's load event
// rather than something that happens during the bootstrap import or on a later navigation.

// Each page gets its own array, captured inside the generated component module at import time. A page from
// an earlier case can still fire its load listener while a later case is running, so a single array shared
// through the global makes the negative cases fail for a reason that has nothing to do with the page under
// test. If a "mounts nothing" case starts reporting mounts, check this before checking the runtime.
type Sink = string[];

const labelTemplate = (bindingId: string, text: string) => [{
  type: "element",
  tag: "main",
  attrs: [{ kind: "static", name: "id", value: `${text}-scope` }],
  events: [],
  children: [
    { type: "interpolation", expression: `${text}.value`, bindingId },
    {
      type: "element",
      tag: "button",
      attrs: [{ kind: "static", name: "id", value: `${text}-probe` }],
      events: [{ name: "click", handler: "probe", modifiers: [] }],
      children: [{ type: "text", value: "Probe" }],
    },
  ],
}];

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

function lineComponent(): ComponentDefinition {
  return defineComponent({
    id: "cart-line",
    name: "CartLine",
    file: "line.vue",
    handlers: ["probe"],
    async script(ctx) {
      return { line: ctx.ref("server-line"), probe() {} };
    },
    template: labelTemplate("b1", "line") as never,
  });
}

function totalComponent(): ComponentDefinition {
  return defineComponent({
    id: "cart-total",
    name: "CartTotal",
    file: "total.vue",
    handlers: ["probe"],
    async script(ctx) {
      return { total: ctx.ref("server-total"), probe() {} };
    },
    template: labelTemplate("b2", "total") as never,
  });
}

// The page renders two child scopes, each with its own onMounted, which is the shape a cart with a line
// list and a total has.
function cartPage(): ComponentDefinition {
  return defineComponent({
    id: "cart-page",
    name: "CartPage",
    file: "cart.vue",
    handlers: [],
    async script() {
      return {};
    },
    template: [
      { type: "element", tag: "CartLine", attrs: [], events: [], children: [] },
      { type: "element", tag: "CartTotal", attrs: [], events: [], children: [] },
    ] as never,
  });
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
  mounted: Sink;
  mountedRightAfterBootstrap: Sink;
  // What the page looked like at the instant the load event reached the window, read at capture so the
  // bootstrap's own listener has not run yet.
  label: (id: string) => string;
};

async function loadPage(
  pageMeta: Record<string, unknown> | undefined,
  options: { readyState?: string; blockLoad?: boolean; blockDomContentLoaded?: boolean } = {},
): Promise<Loaded> {
  const mounted: Sink = [];
  (globalThis as Record<string, unknown>).__RESUX_TEST_MOUNTED__ = mounted;
  const tempDir = path.join(os.tmpdir(), `resux-resume-scopes-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const runtimeUrl = `${pathToFileURL(runtimeFile).href}?test=${Date.now()}`;
  await writeClientRuntimeModule(runtimeFile);

  const componentModule = async (id: string, name: string, file: string, text: string, bindingId: string) => {
    const moduleFile = path.join(tempDir, `${id}.mjs`);
    await writeFile(
      moduleFile,
      `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const sink = globalThis.__RESUX_TEST_MOUNTED__;
const script = async function (ctx) {
  const value = ctx.ref("server-${text}");
  ctx.onMounted(() => {
    sink.push(${JSON.stringify(id)});
    value.value = "mounted-${text}";
  });
  return { ${text}: value, probe() {} };
};
const template = ${JSON.stringify(labelTemplate(bindingId, text))};
export default createClientComponent({ id: ${JSON.stringify(id)}, name: ${JSON.stringify(name)}, file: ${JSON.stringify(file)}, handlers: ["probe"], script, template });
`,
      "utf8",
    );
    return pathToFileURL(moduleFile).href;
  };

  const modules = {
    app: await (async () => {
      const appFile = path.join(tempDir, "app.mjs");
      await writeFile(
        appFile,
        `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const template = [{ type: "element", tag: "ResuxPage", attrs: [], events: [], children: [] }];
export default createClientComponent({ id: "app", name: "App", file: "app.vue", handlers: [], script: async function () { return {}; }, template });
`,
        "utf8",
      );
      return pathToFileURL(appFile).href;
    })(),
    "cart-page": await (async () => {
      const pageFile = path.join(tempDir, "cart-page.mjs");
      await writeFile(
        pageFile,
        `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const template = [
  { type: "element", tag: "CartLine", attrs: [], events: [], children: [] },
  { type: "element", tag: "CartTotal", attrs: [], events: [], children: [] },
];
export default createClientComponent({ id: "cart-page", name: "CartPage", file: "cart.vue", handlers: [], script: async function () { return {}; }, template });
`,
        "utf8",
      );
      return pathToFileURL(pageFile).href;
    })(),
    "cart-line": await componentModule("cart-line", "CartLine", "line.vue", "line", "b1"),
    "cart-total": await componentModule("cart-total", "CartTotal", "total.vue", "total", "b2"),
  };

  const components = { CartPage: cartPage(), CartLine: lineComponent(), CartTotal: totalComponent() };
  const rendered = await renderApp({
    app: appShell(),
    page: cartPage(),
    pageMeta,
    route: { path: "/cart", params: {}, query: {} },
    components,
    modules,
  });

  const window = new Window({ url: "http://localhost/cart" });
  window.document.body.innerHTML = `<div id="__resux">${rendered.html}</div>`;
  if (options.readyState) {
    // The shortcut reads this before it decides between booting now and waiting for the event.
    Object.defineProperty(window.document, "readyState", { value: options.readyState, configurable: true });
  }
  if (options.blockDomContentLoaded) {
    // Swallow DOMContentLoaded at capture, the same way blockLoad swallows load: whatever a case proves about a
    // document that is still loading, it must not depend on an event the test does not deliver itself.
    window.document.addEventListener("DOMContentLoaded", (event) => event.stopImmediatePropagation(), true);
  }
  if (options.blockLoad) {
    // Swallow the event at capture so no load listener the bootstrap adds can ever run. Whatever mounts
    // after this did not mount because of the event.
    window.addEventListener("load", (event) => event.stopImmediatePropagation(), true);
  }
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
  await import(runtimeUrl);

  const bootstrapFile = path.join(tempDir, "bootstrap.mjs");
  await writeFile(bootstrapFile, getResumeBootstrapSource({ eventNames: ["click"], runtimeSrc: runtimeUrl }), "utf8");
  await import(`${pathToFileURL(bootstrapFile).href}?t=${Date.now()}`);

  // Read before yielding to the event loop: anything here happened during the bootstrap, not at load.
  const mountedRightAfterBootstrap = [...mounted];
  const label = (id: string) => {
    const span = window.document.querySelector(`#${id}-scope [data-rx-text]`);
    return span ? (span.textContent ?? "") : "";
  };
  return { window, mounted, mountedRightAfterBootstrap, label };
}

// The cases below assume two things about happy-dom that are easy to get wrong and expensive to debug: its document
// flips from "interactive" to "complete" a few milliseconds after the window exists, and it never dispatches
// DOMContentLoaded. Both are measured here, so a happy-dom upgrade that changes either fails this case instead of
// turning the cases below into flakes.
describe("what happy-dom does with the document lifecycle", () => {
  it("reaches complete on its own and never dispatches DOMContentLoaded", async () => {
    const window = new Window({ url: "http://localhost/cart" });
    const seen: string[] = [];
    window.document.addEventListener("DOMContentLoaded", () => seen.push("domcontentloaded"));
    window.addEventListener("load", () => seen.push("load"));
    // This case measures when happy-dom reaches "complete", so the wait is for that state rather than for a slice of
    // time that assumes it happened. The negative below stays: a DOMContentLoaded would be recorded before the wait ends.
    await waitForCondition(() => window.document.readyState === "complete", 3000);
    expect(window.document.readyState).toBe("complete");
    expect(seen).not.toContain("domcontentloaded");
  }, 30000);
});

describe("resumeAtLoad resumes every page scope, at DOMContentLoaded", () => {
  it("mounts two page scopes with no interaction when the page opted in", async () => {
    const page = await loadPage({ resumeAtLoad: true });
    await waitFor(() => page.mounted.length === 2);
    expect([...page.mounted].sort()).toEqual(["cart-line", "cart-total"]);
    await waitFor(() => page.label("line") === "mounted-line" && page.label("total") === "mounted-total");
  }, 30000);

  it("does not mount during the bootstrap import", async () => {
    // readyState is pinned to "loading", because the alternative is a race: happy-dom flips its document to
    // "complete" a few milliseconds after the window is constructed, so an unpinned case boots through the shortcut
    // on a loaded machine and registers a listener on an idle one, and the assertion then depends on which side of
    // that flip the bootstrap import landed. happy-dom never dispatches DOMContentLoaded itself (measured), so the
    // event below is the test's, and nothing can mount before it.
    const page = await loadPage({ resumeAtLoad: true }, { readyState: "loading" });
    // Whatever path runs later, the bootstrap itself must not resume the page on the way in.
    expect(page.mountedRightAfterBootstrap).toEqual([]);
    page.window.document.dispatchEvent(new page.window.Event("DOMContentLoaded"));
    await waitFor(() => page.mounted.length === 2);
    expect([...page.mounted].sort()).toEqual(["cart-line", "cart-total"]);
  }, 30000);

  // The two cases below are a pair. Both swallow the load event, so the only difference is the document's
  // readyState when the bootstrap runs. If the shortcut were dead code, the first case would mount nothing.
  // The load event is still swallowed in both: a marked page must never wait for it.
  it("mounts without any load event when the document has already finished loading", async () => {
    const page = await loadPage({ resumeAtLoad: true }, { readyState: "complete", blockLoad: true });
    // Ten seconds, not three: the mount is two dynamic imports plus two scope creations, and a machine running the
    // rest of the suite alongside it can take longer than three seconds without anything being wrong.
    await waitFor(() => page.mounted.length === 2, 10000);
    expect([...page.mounted].sort()).toEqual(["cart-line", "cart-total"]);
  }, 30000);

  it("mounts nothing before the document is parsed while it is still loading", async () => {
    const page = await loadPage({ resumeAtLoad: true }, {
      readyState: "loading",
      blockLoad: true,
      blockDomContentLoaded: true,
    });
    // Nothing at the import, and nothing on its own either. The wait is only a wait for the code under test:
    // DOMContentLoaded is swallowed at capture, so no event can arrive and make the negative false. The case
    // below this one delivers the event itself and proves the mount happens on it. The 200 ms is therefore the
    // assertion and not a stand-in for a condition: there is nothing to wait for, and shortening it would only make the
    // absence cheaper to observe, not better observed.
    expect(page.mounted).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(page.mounted).toEqual([]);
    expect(page.label("line")).toBe("server-line");
  }, 30000);

  // The path a real browser takes: the bootstrap runs while the document is still loading, so it registers a
  // listener and waits for the DOM to be parsed. happy-dom finishes its own document before the bootstrap is
  // imported, so the event here is dispatched by the test; that proves the registration and that the resume
  // happens on the event and not before it, not that a browser fires DOMContentLoaded.
  it("waits for DOMContentLoaded when the document is still loading, then mounts both scopes", async () => {
    const page = await loadPage({ resumeAtLoad: true }, { readyState: "loading" });
    expect(page.mounted).toEqual([]);
    page.window.document.dispatchEvent(new page.window.Event("DOMContentLoaded"));
    await waitFor(() => page.mounted.length === 2);
    expect([...page.mounted].sort()).toEqual(["cart-line", "cart-total"]);
    await waitFor(() => page.label("line") === "mounted-line" && page.label("total") === "mounted-total");
  }, 30000);

  it("mounts neither scope when the page did not opt in", async () => {
    const page = await loadPage(undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(page.mounted).toEqual([]);
    expect(page.label("line")).toBe("server-line");
    expect(page.label("total")).toBe("server-total");
  }, 30000);
});
