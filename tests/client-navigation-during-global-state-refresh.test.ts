import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { nextRuntimeImportQuery, waitForCondition, writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

// The same seam as the handler and async-data cases, on the global-state refresh path: a scope that reads a global
// key is resumed and patched when that key changes. Its script can await, and a navigation during that await leaves
// the refresh holding a record for the page that left, whose block ids point at the new page's blocks.
//
// The page script's await is gated from the test, so the interleaving is the one this test chooses.

const pageTemplate = `[{ type: "element", tag: "div", attrs: [], events: [], if: { expression: "order", blockId: "b0" }, children: [{ type: "text", value: "OLD" }] }]`;
const headerTemplate = `[{ type: "element", tag: "button", attrs: [{ kind: "static", name: "id", value: "bump" }], events: [{ name: "click", handler: "bump", modifiers: [] }], children: [{ type: "text", value: "bump" }] }]`;

async function mount() {
  const tempDir = path.join(os.tmpdir(), `resux-nav-during-refresh-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  await writeClientRuntimeModule(runtimeFile);
  const runtimeUrl = pathToFileURL(runtimeFile).href;

  const headerFile = path.join(tempDir, "header.mjs");
  await writeFile(
    headerFile,
    `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const script = async function (ctx) {
  const items = ctx.useGlobalState("cart", () => ["one"]);
  function bump() { items.value = []; }
  return { items, bump };
};
export default createClientComponent({ id: "m2", name: "Header", file: "header.vue", script, template: ${headerTemplate}, handlers: ["bump"] });
`,
    "utf8",
  );

  const pageFile = path.join(tempDir, "page.mjs");
  await writeFile(
    pageFile,
    `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const script = async function (ctx) {
  const items = ctx.useGlobalState("cart", () => ["one"]);
  const order = ctx.ref("A");
  globalThis.__rxPageStarted = true;
  await globalThis.__rxGate;
  globalThis.__rxPageFinished = true;
  return { order, items };
};
export default createClientComponent({ id: "m3", name: "Page", file: "page.vue", script, template: ${pageTemplate}, handlers: [] });
`,
    "utf8",
  );

  const nextFile = path.join(tempDir, "next.mjs");
  await writeFile(
    nextFile,
    `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const script = async function (ctx) {
  return { order: ctx.ref("B") };
};
export default createClientComponent({ id: "m4", name: "Next", file: "next.vue", script, template: ${pageTemplate}, handlers: [] });
`,
    "utf8",
  );

  const window = new Window({ url: "http://localhost/checkout" });
  window.document.body.innerHTML = `<div id="__resux"><span data-rx-layout="default"><button id="bump" data-rx-on-click="s2:m2:bump">bump</button><a id="away" href="/order/1">order</a><span data-rx-page=""><!--rx-block:s3:b0-->OLD<!--/rx-block--></span></span></div>`;

  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  Object.assign(globalThis, {
    document: window.document,
    window,
    location: window.location,
    history: window.history,
    fetch: async () =>
      new Response(
        JSON.stringify({
          html: `<span data-rx-layout="default"><span data-rx-page=""><!--rx-block:s3:b0-->NEW<!--/rx-block--></span></span>`,
          head: { title: "Order" },
          payload: {
            route: { path: "/order/1", params: {}, query: {} },
            scopes: { s3: { id: "s3", moduleId: "m4", props: {}, state: {}, globalStateKeys: [], asyncData: {} } },
            modules: { m4: pathToFileURL(nextFile).href },
            config: { public: {} },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    __RESUX__: {
      route: { path: "/checkout", params: {}, query: {} },
      globalState: { cart: ["one"] },
      scopes: {
        s2: { id: "s2", moduleId: "m2", props: {}, state: {}, globalStateKeys: ["cart"], asyncData: {} },
        s3: { id: "s3", moduleId: "m3", props: {}, state: {}, globalStateKeys: ["cart"], asyncData: {} },
      },
      modules: { m2: pathToFileURL(headerFile).href, m3: pathToFileURL(pageFile).href },
      config: { public: {} },
    },
    __RESUX_INSTALLED__: false,
    __rxGate: gate,
    __rxPageStarted: false,
    __rxPageFinished: false,
  });

  await import(`${runtimeUrl}?test=${nextRuntimeImportQuery()}`);
  return { window, release };
}

describe("a global-state refresh still running when the page is replaced", () => {
  it("does not write the previous page's blocks over the page that replaced it", async () => {
    const { window, release } = await mount();
    // The bump handler writes the global key the page scope reads, which resumes that scope; its script awaits.
    const deadline = Date.now() + 5000;
    while (!(globalThis as Record<string, unknown>).__rxPageStarted && Date.now() < deadline) {
      window.document.querySelector("#bump")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect((globalThis as Record<string, unknown>).__rxPageStarted).toBe(true);
    window.document.querySelector("a")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
    await waitForCondition(() => window.document.body.innerHTML.includes("NEW"), 3000);
    release();
    await waitForCondition(() => Boolean((globalThis as Record<string, unknown>).__rxPageFinished), 3000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(window.location.pathname).toBe("/order/1");
    expect(window.document.querySelector("[data-rx-page]")!.innerHTML).toContain("NEW");
  });
});
