import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { nextRuntimeImportQuery, waitForCondition, writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

// The same seam as the handler case, one layer down: a scope's async data is still resolving when the page under it
// is replaced. resumePendingAsyncData awaits the completion and then renders and patches, so without a check the
// previous page's blocks land on the new page's blocks with the same ids.
//
// The async data handler's await is gated from the test, so the interleaving is the one this test chooses.

const pageTemplate = `[{ type: "element", tag: "div", attrs: [], events: [], if: { expression: "order", blockId: "b0" }, children: [{ type: "text", value: "OLD" }] }]`;

async function mount() {
  const tempDir = path.join(os.tmpdir(), `resux-nav-during-asyncdata-${nextRuntimeImportQuery()}`);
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
  ctx.useAsyncData("order:1", async () => {
    globalThis.__rxStarted = true;
    await globalThis.__rxGate;
    order.value = null;
    globalThis.__rxFinished = true;
    return null;
  });
  return { order };
};
export default createClientComponent({ id: "m1", name: "Checkout", file: "checkout.vue", script, template: ${pageTemplate}, handlers: [] });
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
  window.document.body.innerHTML = `<div id="__resux"><span data-rx-layout="default"><a id="away" href="/order/1">order</a><span data-rx-page=""><!--rx-block:s3:b0-->OLD<!--/rx-block--></span></span></div>`;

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
      scopes: {
        s3: {
          id: "s3",
          moduleId: "m1",
          props: {},
          state: {},
          globalStateKeys: [],
          asyncData: { "order:1": { value: null, pending: true, error: null } },
        },
      },
      modules: { m1: pathToFileURL(checkoutFile).href },
      config: { public: {} },
    },
    __RESUX_INSTALLED__: false,
    __rxGate: gate,
    __rxStarted: false,
    __rxFinished: false,
  });

  await import(`${runtimeUrl}?test=${nextRuntimeImportQuery()}`);
  await waitForCondition(() => Boolean((globalThis as Record<string, unknown>).__rxStarted), 5000);
  return { window, release };
}

describe("async data still resolving when its page is replaced", () => {
  it("does not write its own blocks over the page that replaced it", async () => {
    const { window, release } = await mount();
    window.document.querySelector("a")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
    await waitForCondition(() => window.document.body.innerHTML.includes("NEW"), 3000);
    release();
    await waitForCondition(() => Boolean((globalThis as Record<string, unknown>).__rxFinished), 3000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(window.location.pathname).toBe("/order/1");
    expect(window.document.querySelector("[data-rx-page]")!.innerHTML).toContain("NEW");
  });
});
