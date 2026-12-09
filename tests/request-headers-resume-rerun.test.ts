import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, useRequestHeaders, type ComponentDefinition } from "resuxjs/runtime";
import { getResumeBootstrapSource } from "../src/runtime/resume.js";
import { writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

// A page reads the visitor's cookie with useRequestHeaders() in its setup. The server render has the request, so
// the served HTML carries the cookie value. A scope resumes in the browser by running the same setup again, and a
// render that runs on the client has no request behind it, so useRequestHeaders() returns {} there. This test loads
// the served HTML, clicks once so the scope resumes, and reads what the page shows afterwards, for a value held in
// a plain ref, in useState and in useGlobalState.

const template = [{
  type: "element",
  tag: "main",
  attrs: [],
  events: [],
  children: [
    { type: "interpolation", expression: "cart.value", bindingId: "b1" },
    { type: "interpolation", expression: "marker.value", bindingId: "b2" },
    {
      type: "element",
      tag: "button",
      attrs: [{ kind: "static", name: "id", value: "probe" }],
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

type Holder = "ref" | "useState" | "useGlobalState";

// The statement that creates `cart`. The server and the browser module run the same one; only the browser's
// useRequestHeaders() is empty.
function holder(kind: Holder, readHeaders: string): string {
  const read = `const cookie = ${readHeaders}(["cookie"]).cookie ?? ""; const match = cookie.match(/nun-cart=([^;]+)/); const initial = match ? match[1] : "none";`;
  if (kind === "useState") return `${read} const cart = ctx.useState("cart", () => initial);`;
  if (kind === "useGlobalState") return `${read} const cart = ctx.useGlobalState("cart", () => initial);`;
  return `${read} const cart = ctx.ref(initial);`;
}

function cartPage(kind: Holder = "ref"): ComponentDefinition {
  return defineComponent({
    id: "cart-page",
    name: "CartPage",
    file: "cart.vue",
    handlers: ["probe"],
    async script(ctx) {
      const cookie = useRequestHeaders(["cookie"]).cookie ?? "";
      const match = cookie.match(/nun-cart=([^;]+)/);
      const initial = match ? match[1] : "none";
      // The same choice the browser module makes in holder().
      const cart = kind === "useState"
        ? ctx.useState("cart", () => initial)
        : kind === "useGlobalState"
          ? ctx.useGlobalState("cart", () => initial)
          : ctx.ref(initial);
      const marker = ctx.ref("pending");
      return { cart, marker, probe() { marker.value = "resumed"; } };
    },
    template: template as never,
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for the page.");
}

async function loadServedPage(cookie: string, kind: Holder) {
  const tempDir = path.join(os.tmpdir(), `resux-reqhdr-rerun-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const runtimeUrl = `${pathToFileURL(runtimeFile).href}?test=${Date.now()}`;
  await writeClientRuntimeModule(runtimeFile);

  // The browser module is the same setup as the server's: it reads the cookie through useRequestHeaders().
  const pageFile = path.join(tempDir, "cart-page.mjs");
  await writeFile(
    pageFile,
    `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const script = async function (ctx) {
  ${holder(kind, "ctx.useRequestHeaders")}
  const marker = ctx.ref("pending");
  return { cart, marker, probe() { marker.value = "resumed"; } };
};
const template = ${JSON.stringify(template)};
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
  const modules = { app: pathToFileURL(appFile).href, "cart-page": pathToFileURL(pageFile).href };

  const rendered = await renderApp({
    app: appShell(),
    page: cartPage(kind),
    route: { path: "/cart", params: {}, query: {} },
    components: { CartPage: cartPage(kind) },
    modules,
    requestHeaders: { cookie },
  });

  const window = new Window({ url: "http://localhost/cart" });
  window.document.body.innerHTML = `<div id="__resux">${rendered.html}</div>`;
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

  const read = (binding: string) => {
    const span = window.document.querySelector(`[data-rx-text$=":${binding}"]`);
    return span ? (span.textContent ?? "") : "";
  };
  const shown = () => read("b1");
  // Only true once the click has resumed the scope and its handler has run in the browser.
  const resumed = () => read("b2") === "resumed";
  const click = () => {
    const target = window.document.querySelector("#probe");
    if (!target) throw new Error("no #probe to click");
    target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
  };
  return { html: rendered.html, shown, resumed, click };
}

// What survives. A resume reruns the setup in the browser, where useRequestHeaders() is {}. A plain ref is rebuilt
// from that empty answer and flips; state the server seeded (useState, useGlobalState) is restored from the payload
// and the browser's factory result is ignored. The "ref" case is the control that shows the harness can see a flip.
// State is matched by key between the server's payload and the browser's setup, which is why seeding useState or
// useGlobalState on the server works. The browser module below is a hand-written mirror of the setup, so this proves
// the runtime's resume and state semantics, not what the compiler emits for a .vue file.
// It documents a hazard that awaits the user's decision (a client-readable cookie composable versus seeded state);
// it is not endorsed behaviour.
describe("a value derived from useRequestHeaders() across a scope resume", () => {
  const cases: Array<[Holder, string]> = [
    ["ref", "none"],
    ["useState", "abc123"],
    ["useGlobalState", "abc123"],
  ];
  for (const [kind, afterResume] of cases) {
    it(`${kind}: served as abc123, shows ${afterResume} after a resume`, async () => {
      const page = await loadServedPage("nun-cart=abc123", kind);
      expect(page.html).toContain(">abc123<");
      expect(page.shown()).toBe("abc123");
      expect(page.resumed()).toBe(false);
      page.click();
      await waitFor(() => page.resumed());
      expect(page.shown()).toBe(afterResume);
    }, 30000);
  }
});
