import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { writeClientRuntimeModule, nextRuntimeImportQuery } from "./helpers/runtime-fixtures.js";

// The runtime's click listener runs on every click, so its first statements run in whatever host installed it. A host
// can have a document and a window and still have no location (a test harness, a bare runtime): `location.href` read
// bare there throws a ReferenceError, and because it is the listener's first statement, the handler the click belongs
// to never runs. That is how tests/reactive-writes-outside-handler.test.ts went six-for-six red on the unified
// hold-rule branch while main was green: the rule recorded the click's page before deciding anything.
//
// This is the guard for that class rather than a copy of the fix: it mounts the runtime the way that fixture does, with
// no location anywhere on the global, and asserts a click still reaches its handler.

async function mountBarePage(): Promise<Window> {
  const tempDir = path.join(os.tmpdir(), `resux-bare-click-${Date.now()}-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const handlerFile = path.join(tempDir, "handler.mjs");
  await writeClientRuntimeModule(runtimeFile);

  await writeFile(
    handlerFile,
    `import { createClientComponent } from ${JSON.stringify(pathToFileURL(runtimeFile).href)};
const __template = [{ type: "interpolation", expression: "n.value", bindingId: "b0" }];
function script(ctx) {
  const n = ctx.useState("n", () => 0);
  function bump() {
    n.value = n.value + 1;
  }
  globalThis.__rxBareClickState = n;
  return { n, bump };
}
export default createClientComponent({ id: "m0", name: "Bare", file: "Bare.vue", script, template: __template, handlers: ["bump"] });
`,
    "utf8",
  );

  delete (globalThis as { __rxBareClickState?: unknown }).__rxBareClickState;
  const window = new Window();
  window.document.body.innerHTML = `
    <button id="handled" data-rx-on-click="s0:m0:bump">bump</button>
    <span id="plain">no handler</span>
    <a id="link" href="/other">other page</a>
    <span data-rx-text="s0:b0">0</span>
  `;
  Object.assign(globalThis, {
    document: window.document,
    window,
    __RESUX__: {
      route: { path: "/", params: {}, query: {} },
      scopes: { s0: { id: "s0", moduleId: "m0", state: { n: 0 }, asyncData: {} } },
      modules: { m0: pathToFileURL(handlerFile).href },
    },
    __RESUX_INSTALLED__: false,
  });
  await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
  return window;
}

/** Every error the click produced, whether the DOM swallowed it or not. */
function clickAndCollectErrors(window: Window, selector: string): unknown[] {
  const errors: unknown[] = [];
  const onError = (event: { error?: unknown; message?: unknown }) => errors.push(event.error ?? event.message);
  window.addEventListener("error", onError);
  try {
    window.document.querySelector(selector)!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
  } catch (error) {
    errors.push(error);
  }
  window.removeEventListener("error", onError);
  return errors;
}

/** The handler runs after the scope resumes, so the assertion waits for it rather than reading it synchronously. */
async function waitForCount(expected: number, timeoutMs = 1500): Promise<number | undefined> {
  const startedAt = Date.now();
  const read = () => (globalThis as { __rxBareClickState?: { value: number } }).__rxBareClickState?.value;
  while (Date.now() - startedAt < timeoutMs) {
    if (read() === expected) return read();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return read();
}

/**
 * An async listener that throws rejects instead of raising a window error, so a prefetch failure in this host shows up
 * here rather than in clickAndCollectErrors. Both are collected so neither path can go quiet.
 */
async function collectWhile(run: () => void, settleMs = 300): Promise<unknown[]> {
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    run();
    await new Promise((resolve) => setTimeout(resolve, settleMs));
  } finally {
    process.off("unhandledRejection", onRejection);
  }
  return rejections;
}

describe("the click listener in a host with no location", () => {
  it("mounts without a location on the global", async () => {
    await mountBarePage();
    expect(typeof (globalThis as { location?: unknown }).location).toBe("undefined");
  });

  it("runs the handler a click belongs to instead of throwing on the way in", async () => {
    const window = await mountBarePage();
    const errors = clickAndCollectErrors(window, "#handled");
    expect(errors).toEqual([]);
    expect(await waitForCount(1)).toBe(1);
    expect(window.document.querySelector("[data-rx-text='s0:b0']")?.textContent).toBe("1");
  });

  it("survives a click on an element with no handler", async () => {
    const window = await mountBarePage();
    const errors = clickAndCollectErrors(window, "#plain");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(errors).toEqual([]);
    expect((globalThis as { __rxBareClickState?: { value: number } }).__rxBareClickState?.value).toBeUndefined();
  });

  it("survives a hover on a link, which prefetches without any click", async () => {
    const window = await mountBarePage();
    const rejections = await collectWhile(() => {
      window.document
        .querySelector("#link")!
        .dispatchEvent(new window.MouseEvent("pointerover", { bubbles: true }));
    });
    expect(rejections).toEqual([]);
    expect((globalThis as { __rxBareClickState?: { value: number } }).__rxBareClickState?.value).toBeUndefined();
  });

  it("survives a click on a same-origin link it cannot route", async () => {
    const window = await mountBarePage();
    const errors = clickAndCollectErrors(window, "#link");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(errors).toEqual([]);
  });
});
