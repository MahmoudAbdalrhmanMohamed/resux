import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { writeClientRuntimeModule, nextRuntimeImportQuery } from "./helpers/runtime-fixtures.js";

// A store's cart price line is written from a debounced fetch: a timer fires, an async function resumes after its
// await, and the ref it assigns has to reach the DOM. A scope used to patch only when a handler settled, so a write
// that landed after that (a timer, an interval, a socket callback) rendered nothing until the next click. That is the
// "first click shows the old total" the store reported, and it is a money bug on the price line.

type PageOptions = { plainRef?: boolean; twoRefs?: boolean };

async function mountTimerPage(options: PageOptions = {}): Promise<Window> {
  const tempDir = path.join(os.tmpdir(), `resux-reactivity-timer-${Date.now()}-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const handlerFile = path.join(tempDir, "handler.mjs");
  await writeClientRuntimeModule(runtimeFile);

  const twoRefs = options.twoRefs;
  const template = twoRefs
    ? `[{ type: "interpolation", expression: "a.value + ':' + b.value", bindingId: "b0" }]`
    : `[{ type: "interpolation", expression: "n.value", bindingId: "b0" }]`;
  const declaration = twoRefs
    ? `const a = ctx.useState("a", () => 0);\n  const b = ctx.useState("b", () => 0);`
    : options.plainRef
      ? `const n = ctx.ref(0);`
      : `const n = ctx.useState("n", () => 0);`;
  const write = twoRefs
    ? `a.value = a.value + 1;\n    b.value = b.value + 1;`
    : `n.value = n.value + 1;`;
  const returned = twoRefs ? `return { a, b, start, bumpDirect };` : `return { n, start, bumpDirect };`;

  await writeFile(
    handlerFile,
    `import { createClientComponent } from ${JSON.stringify(pathToFileURL(runtimeFile).href)};
const __template = ${template};
async function script(ctx) {
  ${declaration}
  async function bump() {
    await Promise.resolve();
    ${write}
  }
  function start() {
    setTimeout(() => { void bump(); }, 0);
  }
  function bumpDirect() {
    void bump();
  }
  ${twoRefs ? "" : "globalThis.__rxTestState = n;"}
  ${returned}
}
export default createClientComponent({ id: "m0", name: "Timer", file: "Timer.vue", script, template: __template, handlers: ["start", "bumpDirect"] });
`,
    "utf8",
  );

  const initial = twoRefs ? "0:0" : "0";
  const window = new Window();
  window.document.body.innerHTML = `
    <button id="timer" data-rx-on-click="s0:m0:start">start timer</button>
    <button id="direct" data-rx-on-click="s0:m0:bumpDirect">bump now</button>
    <span data-rx-text="s0:b0">${initial}</span>
  `;
  Object.assign(globalThis, {
    document: window.document,
    window,
    __RESUX__: {
      route: { path: "/", params: {}, query: {} },
      scopes: {
        s0: { id: "s0", moduleId: "m0", state: twoRefs ? { a: 0, b: 0 } : { n: 0 }, asyncData: {} },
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

function textOf(window: Window): string | null | undefined {
  return window.document.querySelector("[data-rx-text='s0:b0']")?.textContent;
}

async function waitForText(window: Window, expected: string, timeoutMs = 1500): Promise<string | null | undefined> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (textOf(window) === expected) {
      return textOf(window);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return textOf(window);
}

// Counts DOM mutation batches until the page goes quiet instead of for a fixed window. A fixed window is a timing
// assumption: under load a patch can land after it (counting zero) and a second batch from the same flush can land
// inside it (counting two), and neither says anything about the runtime. Settling on "a mutation happened, then
// nothing for 150ms" is the property the assertions are actually about, and an empty observation runs to the cap,
// which is what makes "no mutation" a stronger claim than a 120ms silence.
async function countMutations(window: Window, run: () => void | Promise<void>): Promise<number> {
  const target = window.document.querySelector("[data-rx-text='s0:b0']")!.parentElement!;
  let mutations = 0;
  let lastMutationAt = 0;
  const observer = new window.MutationObserver(() => {
    mutations += 1;
    lastMutationAt = Date.now();
  });
  observer.observe(target, { childList: true, subtree: true, characterData: true });
  await run();
  const startedAt = Date.now();
  const quietAfter = 150;
  const cap = 2000;
  while (Date.now() - startedAt < cap) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const quietFor = Date.now() - (lastMutationAt || startedAt);
    if (mutations > 0 && quietFor >= quietAfter) break;
  }
  observer.disconnect();
  return mutations;
}

describe("state written outside a handler", () => {
  it("patches a write made after an await that started from a timer", async () => {
    const window = await mountTimerPage();
    click(window, "#timer");
    expect(await waitForText(window, "1")).toBe("1");
  });

  it("still patches a write made after an await inside the handler", async () => {
    const window = await mountTimerPage();
    click(window, "#direct");
    expect(await waitForText(window, "1")).toBe("1");
  });

  it("patches a plain ref created in setup, not only useState", async () => {
    const window = await mountTimerPage({ plainRef: true });
    click(window, "#timer");
    expect(await waitForText(window, "1")).toBe("1");
  });

  it("patches once when several refs change in the same task", async () => {
    const window = await mountTimerPage({ twoRefs: true });
    const mutations = await countMutations(window, async () => {
      click(window, "#timer");
      await waitForText(window, "1:1");
    });
    expect(textOf(window)).toBe("1:1");
    // Two batches: the handler's own render pass, then one patch for both timer writes. Three would mean the two
    // writes in the same task were not coalesced.
    expect(mutations).toBe(2);
  });

  it("does not patch a second time for a write made inside the handler", async () => {
    const window = await mountTimerPage();
    const mutations = await countMutations(window, async () => {
      click(window, "#direct");
      await waitForText(window, "1");
    });
    expect(mutations).toBe(1);
  });
  it("stops the replaced scope's watchers, so a write to the dead ref patches nothing", async () => {
    const window = await mountTimerPage();
    click(window, "#direct");
    await waitForText(window, "1");
    const stale = (globalThis as { __rxTestState?: { value: number } }).__rxTestState;
    expect(stale).toBeTruthy();
    await (window as unknown as { __RESUX_APPLY_DEV_UPDATE__: (payload: { revision: number }) => Promise<void> })
      .__RESUX_APPLY_DEV_UPDATE__({ revision: 2 });
    const live = (globalThis as { __rxTestState?: { value: number } }).__rxTestState;
    // The replaced record's watcher must be stopped: its ref is dead, so a write to it renders nothing. The live
    // record still patches, which is the second half of the same check.
    const deadWrites = await countMutations(window, async () => {
      stale!.value = 9;
    });
    const liveWrites = await countMutations(window, async () => {
      live!.value = 7;
      await waitForText(window, "7");
    });
    expect(deadWrites).toBe(0);
    // At least one: a single write can produce more than one batch, and the count is not what the runtime promises.
    expect(liveWrites).toBeGreaterThanOrEqual(1);
  });
});
