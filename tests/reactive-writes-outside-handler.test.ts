import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { writeClientRuntimeModule, nextRuntimeImportQuery } from "./helpers/runtime-fixtures.js";

// A store's cart price line is written from a debounced fetch: a timer fires, an async function resumes after its
// await, and the ref it assigns has to reach the DOM. Today a scope only patches when a handler settles, so a write
// that lands after that (a timer, an interval, a socket callback) renders nothing until the next click. That is the
// "first click shows the old total" the store reported, and it is a money bug on the price line.

async function mountTimerPage(): Promise<Window> {
  const tempDir = path.join(os.tmpdir(), `resux-reactivity-timer-${Date.now()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const handlerFile = path.join(tempDir, "handler.mjs");
  await writeClientRuntimeModule(runtimeFile);
  await writeFile(
    handlerFile,
    `import { createClientComponent } from ${JSON.stringify(pathToFileURL(runtimeFile).href)};
const __template = [{ type: "interpolation", expression: "n.value", bindingId: "b0" }];
async function script(ctx) {
  const n = ctx.useState("n", () => 0);
  async function bump() {
    await Promise.resolve();
    n.value = n.value + 1;
  }
  function start() {
    setTimeout(() => { void bump(); }, 0);
  }
  function bumpDirect() {
    void bump();
  }
  return { n, start, bumpDirect };
}
export default createClientComponent({ id: "m0", name: "Timer", file: "Timer.vue", script, template: __template, handlers: ["start", "bumpDirect"] });
`,
    "utf8",
  );

  const window = new Window();
  window.document.body.innerHTML = `
    <button id="timer" data-rx-on-click="s0:m0:start">start timer</button>
    <button id="direct" data-rx-on-click="s0:m0:bumpDirect">bump now</button>
    <span data-rx-text="s0:b0">0</span>
  `;
  Object.assign(globalThis, {
    document: window.document,
    window,
    __RESUX__: {
      route: { path: "/", params: {}, query: {} },
      scopes: {
        s0: { id: "s0", moduleId: "m0", state: { n: 0 }, asyncData: {} },
      },
      modules: {
        m0: pathToFileURL(handlerFile).href,
      },
    },
    __RESUX_INSTALLED__: false,
  });
  await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
  return window;
}

function click(window: Window, selector: string): void {
  window.document.querySelector(selector)!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
}

async function readTextAfter(window: Window, waitMs: number): Promise<string | null | undefined> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < waitMs) {
    const text = window.document.querySelector("[data-rx-text='s0:b0']")?.textContent;
    if (text !== "0") {
      return text;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return window.document.querySelector("[data-rx-text='s0:b0']")?.textContent;
}

describe("state written outside a handler", () => {
  it("patches a write made after an await that started from a timer", async () => {
    const window = await mountTimerPage();
    click(window, "#timer");
    expect(await readTextAfter(window, 1500)).toBe("1");
  });

  it("still patches a write made after an await inside the handler", async () => {
    const window = await mountTimerPage();
    click(window, "#direct");
    expect(await readTextAfter(window, 1500)).toBe("1");
  });
});
