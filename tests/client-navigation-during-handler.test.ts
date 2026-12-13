import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { nextRuntimeImportQuery, waitForCondition, writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

// The seam: a handler is still running when the page under it is replaced. Its scope belongs to the page that just
// left, and a block id is only unique inside its scope while every page numbers its page scope the same way, so the
// patches the handler produces point at the new page's blocks. Applying them wrote the previous page's blocks over
// the new one, which is how a page ended up mounted with an empty block and nothing in the console to say why.
//
// The handler's await is gated from the test, so the interleaving is the one this test chooses rather than whatever
// the network happens to do.

const pageTemplate = `[{ type: "element", tag: "div", attrs: [], events: [], if: { expression: "order", blockId: "b0" }, children: [{ type: "text", value: "OLD" }] }]`;

async function mount() {
  const tempDir = path.join(os.tmpdir(), `resux-nav-during-handler-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  await writeClientRuntimeModule(runtimeFile);
  const runtimeUrl = pathToFileURL(runtimeFile).href;

  const checkoutFile = path.join(tempDir, "checkout.mjs");
  await writeFile(
    checkoutFile,
    `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const script = async function (ctx) {
  const order = ctx.ref("A");
  async function place() {
    globalThis.__rxStarted = true;
    await globalThis.__rxGate;
    order.value = null;
    globalThis.__rxFinished = true;
  }
  return { order, place };
};
export default createClientComponent({ id: "m1", name: "Checkout", file: "checkout.vue", script, template: ${pageTemplate}, handlers: ["place"] });
`,
    "utf8",
  );

  const orderFile = path.join(tempDir, "order.mjs");
  await writeFile(
    orderFile,
    `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const script = async function (ctx) {
  return { order: ctx.ref("B") };
};
export default createClientComponent({ id: "m2", name: "Order", file: "order.vue", script, template: ${pageTemplate}, handlers: [] });
`,
    "utf8",
  );

  const window = new Window({ url: "http://localhost/checkout" });
  window.document.body.innerHTML = `<div id="__resux"><span data-rx-layout="default"><a id="away" href="/order/1">order</a><span data-rx-page=""><!--rx-block:s3:b0-->OLD<!--/rx-block--></span><form data-rx-on-submit="s3:m1:place"><button type="submit">place</button></form></span></div>`;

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
            scopes: { s3: { id: "s3", moduleId: "m2", props: {}, state: {}, globalStateKeys: [], asyncData: {} } },
            modules: { m2: pathToFileURL(orderFile).href },
            config: { public: {} },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    __RESUX__: {
      route: { path: "/checkout", params: {}, query: {} },
      scopes: { s3: { id: "s3", moduleId: "m1", props: {}, state: {}, globalStateKeys: [], asyncData: {} } },
      modules: { m1: pathToFileURL(checkoutFile).href },
      config: { public: {} },
    },
    __RESUX_INSTALLED__: false,
    __rxGate: gate,
    __rxStarted: false,
    __rxFinished: false,
  });

  await import(`${runtimeUrl}?test=${nextRuntimeImportQuery()}`);
  // The delegated listeners are registered at the end of the runtime's own async boot, so a submit dispatched
  // before that reaches nothing. Submit until the handler has started.
  const form = window.document.querySelector("form")!;
  const started = () => Boolean((globalThis as Record<string, unknown>).__rxStarted);
  const deadline = Date.now() + 5000;
  while (!started() && Date.now() < deadline) {
    form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return { window, release, started };
}

describe("a handler still running when its page is replaced", () => {
  it("does not write its own blocks over the page that replaced it", async () => {
    const { window, release, started } = await mount();
    expect(started()).toBe(true);
    window.document.querySelector("a")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
    await waitForCondition(() => window.document.body.innerHTML.includes("NEW"), 3000);
    release();
    await waitForCondition(() => Boolean((globalThis as Record<string, unknown>).__rxFinished), 3000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(window.location.pathname).toBe("/order/1");
    expect(window.document.querySelector("[data-rx-page]")!.innerHTML).toContain("NEW");
  });
});
