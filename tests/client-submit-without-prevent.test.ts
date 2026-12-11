import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { writeClientRuntimeModule, nextRuntimeImportQuery } from "./helpers/runtime-fixtures.js";

// A form with a bare @submit used to have its native submit cancelled by the runtime, so the form never posted and the
// handler was the only thing that ran. Only .prevent should stop the browser. This mounts a real client component
// module, dispatches a cancelable submit event and reads defaultPrevented off it.

async function mountForm(eventName: "submit" | "click", modifiers: string[]): Promise<{ window: Window; event: Event; ran: () => number }> {
  const tempDir = path.join(os.tmpdir(), `resux-submit-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const handlerFile = path.join(tempDir, "handler.mjs");
  await writeClientRuntimeModule(runtimeFile);
  const attrs = eventName === "submit"
    ? [{ kind: "dynamic", name: "data-rx-on-submit", value: "'s0:m0:onSubmit'" }]
    : [{ kind: "dynamic", name: "data-rx-on-click", value: "'s0:m0:onSubmit'" }];
  await writeFile(
    handlerFile,
    `import { createClientComponent } from ${JSON.stringify(pathToFileURL(runtimeFile).href)};
const __template = [
  { type: "element", tag: "button", attrs: [], events: [{ name: "click", handler: "toggle" }], children: [{ type: "text", value: "Toggle" }] },
  { type: "element", tag: "section", attrs: [], events: [], if: { expression: "show.value", blockId: "b0" }, children: [
    { type: "element", tag: "form", attrs: ${JSON.stringify(attrs)}, events: [], children: [] } ] }
];
async function script(ctx) {
  const show = ctx.useState("show", () => false);
  function toggle() { show.value = !show.value; }
  function onSubmit(event) { globalThis.__PROBE_RAN__ = (globalThis.__PROBE_RAN__ || 0) + 1; }
  return { show, toggle, onSubmit };
}
export default createClientComponent({ id: "m0", name: "F", file: "F.vue", script, template: __template, handlers: ["toggle", "onSubmit"] });
`,
    "utf8",
  );
  const window = new Window({ url: "http://localhost/" });
  window.document.body.innerHTML = `<button data-rx-on-click="s0:m0:toggle">Toggle</button><span data-rx-block="s0:b0"></span>`;
  Object.assign(globalThis, {
    document: window.document,
    window,
    location: window.location,
    history: window.history,
    __PROBE_RAN__: 0,
    __RESUX__: {
      route: { path: "/", params: {}, query: {} },
      scopes: { s0: { id: "s0", moduleId: "m0", state: {}, asyncData: {} } },
      modules: { m0: pathToFileURL(handlerFile).href },
    },
    __RESUX_INSTALLED__: false,
  });
  await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
  window.document.querySelector("button")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && !window.document.querySelector("form")) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const form = window.document.querySelector("form")!;
  if (modifiers.length > 0) {
    // Modifiers live in their own attribute, which is what readEventModifiers reads (part-07.ts:630).
    form.setAttribute("data-rx-mod-" + eventName, modifiers.join(","));
  }
  const event = eventName === "submit"
    ? new window.Event("submit", { bubbles: true, cancelable: true })
    : new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  form.dispatchEvent(event);
  const deadline2 = Date.now() + 2000;
  while (Date.now() < deadline2 && (globalThis as Record<string, unknown>).__PROBE_RAN__ === 0) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return { window, event, ran: () => Number((globalThis as Record<string, unknown>).__PROBE_RAN__ ?? 0) };
}

describe("a form submit handler", () => {
  it("runs the handler and leaves the native submit alone without .prevent", async () => {
    const { event, ran } = await mountForm("submit", []);
    expect(ran()).toBe(1);
    expect(event.defaultPrevented).toBe(false);
  }, 20000);

  it("still cancels the native submit with .prevent", async () => {
    const { event, ran } = await mountForm("submit", ["prevent"]);
    expect(ran()).toBe(1);
    expect(event.defaultPrevented).toBe(true);
  }, 20000);
});
