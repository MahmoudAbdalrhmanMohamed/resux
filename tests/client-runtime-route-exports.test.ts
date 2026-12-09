import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, type ComponentDefinition } from "resuxjs/runtime";
import { writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

// The client runtime now exports useRoute and friends so a browser module can import them from either
// framework specifier. An export like that has one way to be wrong: capturing the route the page was first
// rendered with, which leaves it pointing at the first page after a client navigation.

const seen: string[] = [];
(globalThis as Record<string, unknown>).__RESUX_TEST_ROUTE_PATHS__ = seen;

function pageFor(name: string, tag: string, id: string): ComponentDefinition {
  return defineComponent({
    id,
    name,
    file: `${name}.vue`,
    handlers: ["probe"],
    async script() {
      return { probe() {} };
    },
    template: [{
      type: "element",
      tag: "main",
      attrs: [],
      events: [],
      children: [{
        type: "element",
        tag,
        attrs: [],
        events: [],
        children: [{ type: "element", tag: "button", attrs: [{ kind: "static", name: "id", value: "probe" }], events: [{ name: "click", handler: "probe", modifiers: [] }], children: [{ type: "text", value: "Probe" }] }],
      }],
    }],
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for the client navigation.");
}

describe("the client runtime's exported route helpers", () => {
  it("reads the route of the page being set up, not the one the runtime first rendered", async () => {
    const tempDir = path.join(os.tmpdir(), `resux-route-export-${Date.now()}`);
    await mkdir(tempDir, { recursive: true });
    const runtimeFile = path.join(tempDir, "runtime-client.mjs");
    const runtimeUrl = `${pathToFileURL(runtimeFile).href}?test=${Date.now()}`;
    await writeClientRuntimeModule(runtimeFile);

    const componentFile = async (name: string, id: string, tag: string) => {
      const file = path.join(tempDir, `${id}.mjs`);
      await writeFile(
        file,
        `import { createClientComponent, useRoute } from ${JSON.stringify(runtimeUrl)};
const script = async function (ctx) {
  globalThis.__RESUX_TEST_ROUTE_PATHS__.push(useRoute().path);
  return { probe() {} };
};
const template = [{ type: "element", tag: "main", attrs: [], events: [], children: [{ type: "element", tag: ${JSON.stringify(tag)}, attrs: [], events: [], children: [{ type: "element", tag: "button", attrs: [{ kind: "static", name: "id", value: "probe" }], events: [{ name: "click", handler: "probe", modifiers: [] }], children: [{ type: "text", value: "Probe" }] }] }] }];
export default createClientComponent({ id: ${JSON.stringify(id)}, name: ${JSON.stringify(name)}, file: ${JSON.stringify(`${name}.vue`)}, handlers: ["probe"], script, template });
`,
        "utf8",
      );
      return pathToFileURL(file).href;
    };

    const modules = {
      "route-first": await componentFile("RouteFirst", "route-first", "first-probe"),
      "route-second": await componentFile("RouteSecond", "route-second", "second-probe"),
    };
    const options = { components: { RouteFirst: pageFor("RouteFirst", "first-probe", "route-first"), RouteSecond: pageFor("RouteSecond", "second-probe", "route-second") }, modules };

    const first = await renderApp({ page: pageFor("RouteFirst", "first-probe", "route-first"), route: { path: "/", params: {}, query: {} }, ...options });
    const next = await renderApp({ page: pageFor("RouteSecond", "second-probe", "route-second"), route: { path: "/next", params: {}, query: {} }, ...options });

    const window = new Window({ url: "http://localhost/" });
    window.document.body.innerHTML = `<div id="__resux"><a href="/next">Next</a>${first.html}</div>`;
    Object.assign(globalThis, {
      document: window.document,
      window,
      location: window.location,
      history: window.history,
      scrollTo: () => undefined,
      fetch: async () => new Response(JSON.stringify({ html: next.html, head: { title: "Next" }, payload: JSON.parse(JSON.stringify(next.payload)) }), { status: 200, headers: { "content-type": "application/json" } }),
      __RESUX__: first.payload,
      __RESUX_INSTALLED__: false,
      __RESUX_GLOBAL_STATE_REFS__: new Map(),
      __RESUX_GLOBAL_STATE_SNAPSHOTS__: new Map(),
    });
    await import(runtimeUrl);

    // Resux resumes lazily, so the page's setup runs when its handler is first used.
    const click = (selector: string) => {
      const target = window.document.querySelector(selector);
      if (!target) throw new Error(`no ${selector} to click`);
      target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
    };
    click("#probe");
    await waitFor(() => seen.length >= 1);
    expect(seen[0]).toBe("/");

    click('a[href="/next"]');
    await waitFor(() => window.document.querySelector("second-probe") !== null);
    click("#probe");
    await waitFor(() => seen.length >= 2);
    expect(seen[1]).toBe("/next");
  }, 30000);
});
