import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { getClientRuntimeSource, getClientRuntimeMediaSource, renderApp, type ComponentDefinition } from "resuxjs/runtime";

let runtimeImportCounter = 0;
export function nextRuntimeImportQuery() {
  runtimeImportCounter += 1;
  return `${Date.now()}-${runtimeImportCounter}`;
}

export function createTestMatchMedia(matches: (query: string) => boolean) {
  return (query: string) => ({
    matches: matches(query),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false
  });
}

export async function installRouteTestRuntime(
  window: Window,
  fetchImpl: typeof fetch,
  extras: Record<string, unknown> = {},
): Promise<void> {
  const tempDir = path.join(os.tmpdir(), `resux-route-runtime-${Date.now()}-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  await writeClientRuntimeModule(runtimeFile);
  Object.assign(globalThis, {
    document: window.document,
    window,
    location: window.location,
    history: window.history,
    fetch: fetchImpl,
    __RESUX__: {
      route: { path: window.location.pathname, params: {}, query: {} },
      scopes: {},
      modules: {},
      config: { public: {} }
    },
    __RESUX_INSTALLED__: false,
    ...extras
  });
  await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
}

export function createRouteTestResponse(pathname: string, html: string, links: Array<Record<string, unknown>>) {
  return new Response(JSON.stringify({
    payload: { route: { path: pathname, params: {}, query: {} }, scopes: {}, modules: {}, config: { public: {} } },
    html,
    head: { link: links }
  }), { status: 200, headers: { "content-type": "application/json" } });
}

// The runtime client dynamically imports its managed-media chunk (media.mjs); fixtures that write
// the runtime to disk must write the chunk next to it or the import rejects.
export async function writeClientRuntimeModule(runtimeFile: string): Promise<void> {
  await writeFile(runtimeFile, getClientRuntimeSource(), "utf8");
  await writeFile(path.join(path.dirname(runtimeFile), "media.mjs"), getClientRuntimeMediaSource(), "utf8");
}

export async function createClientRuntimeFixture(
  prefix: string,
  moduleSource: (runtimeUrl: string) => string,
): Promise<{ runtimeUrl: string; handlerUrl: string }> {
  // nextRuntimeImportQuery() increments the counter, so two fixtures with the same prefix never share a directory,
  // even when they are created in the same millisecond. Reading the counter without bumping it let both land in one
  // directory, where the second would import the first one's cached runtime module.
  const tempDir = path.join(os.tmpdir(), `${prefix}-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const handlerFile = path.join(tempDir, "handler.mjs");
  await writeClientRuntimeModule(runtimeFile);
  const runtimeUrl = pathToFileURL(runtimeFile).href;
  await writeFile(handlerFile, moduleSource(runtimeUrl), "utf8");
  return { runtimeUrl, handlerUrl: pathToFileURL(handlerFile).href };
}

export function installClientRuntimeFixture(
  window: Window,
  state: Record<string, unknown>,
  handlerUrl: string,
  blocks?: Record<string, string[]>,
): void {
  Object.assign(globalThis, {
    document: window.document,
    window,
    location: window.location,
    history: window.history,
    scrollTo: () => undefined,
    __RESUX__: {
      route: { path: "/", params: {}, query: {} },
      scopes: {
        s0: { id: "s0", moduleId: "m0", state, asyncData: {} },
      },
      modules: { m0: handlerUrl },
      ...(blocks ? { blocks } : {}),
    },
    __RESUX_APP__: undefined,
    __RESUX_ROUTER__: undefined,
    __RESUX_INSTALLED__: false,
  });
}

export async function renderRuntimePage(page: ComponentDefinition) {
  const result = await renderApp({
    page,
    route: { path: "/", params: {}, query: {} },
  });
  const parsed = new Window({ url: "http://localhost/" });
  parsed.document.body.innerHTML = result.html;
  return { result, parsed };
}

export type ManagedTeleportCommentRecord = {
  node: Comment;
  metadata: {
    to?: string;
    toBinding?: string;
    liveTargetToken?: string;
    disabled?: boolean;
    defer?: boolean;
    bindings?: Record<string, string>;
    html?: string;
    ssrKey?: string;
  };
};

export function managedTeleportSourceComment(metadata: ManagedTeleportCommentRecord["metadata"]): string {
  const encoded = encodeURIComponent(JSON.stringify(metadata)).replaceAll("-", "%2D");
  return `<!--resux-teleport-source:${encoded}--><!--resux-teleport-end-->`;
}

export type ClientComponentRuntimeFixtureOptions = {
  prefix: string;
  componentName: string;
  template: unknown[];
  scriptSource: string;
  handlers: string[];
};

export async function createClientComponentRuntimeFixture(
  options: ClientComponentRuntimeFixtureOptions,
): Promise<{ runtimeUrl: string; handlerUrl: string }> {
  return createClientRuntimeFixture(options.prefix, (runtimeUrl) => `
import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const template = ${JSON.stringify(options.template)};
${options.scriptSource}
export default createClientComponent({
  id: "m0",
  name: ${JSON.stringify(options.componentName)},
  file: ${JSON.stringify(options.componentName + ".vue")},
  script,
  template,
  handlers: ${JSON.stringify(options.handlers)},
});
`);
}

export type DynamicTeleportRuntimeFixtureOptions = {
  prefix: string;
  componentName: string;
  initialTarget: string;
  nextTarget: string;
  children: unknown[];
};

export async function createDynamicTeleportRuntimeFixture(
  options: DynamicTeleportRuntimeFixtureOptions,
): Promise<{ runtimeUrl: string; handlerUrl: string }> {
  return createClientComponentRuntimeFixture({
    prefix: options.prefix,
    componentName: options.componentName,
    template: [
      {
        type: "element",
        tag: "button",
        attrs: [],
        events: [{ name: "click", handler: "move" }],
        children: [{ type: "text", value: "Move" }],
      },
      {
        type: "element",
        tag: "teleport",
        attrs: [{ kind: "dynamic", name: "to", value: "target.value", bindingId: "b0" }],
        events: [],
        children: options.children,
      },
    ],
    scriptSource: `
export async function script(ctx) {
  const target = ctx.useState("target", () => ${JSON.stringify(options.initialTarget)});
  function move() { target.value = ${JSON.stringify(options.nextTarget)}; }
  return { target, move };
}`,
    handlers: ["move"],
  });
}

export function managedTeleportBindingSourceComment(to: string, html: string): string {
  return managedTeleportSourceComment({
    to,
    disabled: false,
    defer: false,
    bindings: { b0: "s0:b0" },
    html,
  });
}

export function clickRuntimeFixture(window: Window, id: string): void {
  window.document.getElementById(id)!.dispatchEvent(
    new window.MouseEvent("click", { bubbles: true, button: 0 }),
  );
}

export function resetClientRuntimeFixture(): void {
  for (const key of ["document", "window", "location", "history", "scrollTo", "__RESUX__", "__RESUX_APP__", "__RESUX_ROUTER__", "__RESUX_INSTALLED__"]) {
    delete (globalThis as any)[key];
  }
}

export function managedTeleportCommentRecords(root: Node): ManagedTeleportCommentRecord[] {
  const records: ManagedTeleportCommentRecord[] = [];
  const visit = (node: Node) => {
    if (node.nodeType === 8) {
      const comment = node as Comment;
      const prefix = "resux-teleport-source:";
      if (comment.data.startsWith(prefix)) {
        records.push({
          node: comment,
          metadata: JSON.parse(decodeURIComponent(comment.data.slice(prefix.length))),
        });
      }
    }
    for (const child of Array.from(node.childNodes)) {
      visit(child);
    }
  };
  visit(root);
  return records;
}



// Every wait in this file throws when it runs out. A wait that returned quietly turned a lost race into a value
// mismatch one line later in whichever suite lost it, which reads like a broken setup rather than a timeout. The
// message names what was waited for, how long, and the value it saw instead, so a timeout reads as a timeout.
/**
 * The budget for a wait that follows a click which mounts a scope for the first time. That click resolves the component
 * module with a dynamic import before the binding is written, and the import is what a loaded machine pays more for.
 * Measured on this box: click to binding is 259 ms median idle and 919 ms median under eight busy loops, so the 1500 ms
 * default was 61% spent before a Windows runner's own module-import latency was paid, and it failed there. Fixed at
 * 5000 rather than derived from a warm-up measurement: a budget calibrated per run is its own source of flakes, and a
 * fixed number with a recorded margin is honest. It is a longer wait, not a looser one: a scope that never mounts still
 * fails, five seconds later.
 */
export const SCOPE_CLICK_WAIT_MS = 5000;

const WAIT_INTERVAL_MS = 10;

/**
 * The budget every wait in this file runs on, and the same 5000 ms `waitForCondition` already defaults to. The old value
 * was 1500 ms - 150 attempts at 10 ms - and it is spent on a first render plus a dynamic module import, both of which a
 * windows-latest runner pays more for: the client resume loader read "0" instead of "1" there and passed on every other
 * job. A longer wait is not a looser one: a scope that never mounts still fails, five seconds later.
 */
export const WAIT_BUDGET_MS = 5000;

export async function waitForText(
  window: Window,
  expected: string,
  label = "[data-rx-text='s0:b0']",
  timeoutMs = WAIT_BUDGET_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 0; Date.now() < deadline; attempt += 1) {
    if (window.document.querySelector("[data-rx-text='s0:b0']")?.textContent === expected) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, WAIT_INTERVAL_MS));
  }
  const actual = window.document.querySelector("[data-rx-text='s0:b0']")?.textContent;
  throw new Error(
    `waitForText timed out after ${timeoutMs}ms waiting for ${label} to be ${JSON.stringify(expected)}; `
    + `it was ${actual === undefined || actual === null ? String(actual) : JSON.stringify(actual)}.`,
  );
}

export async function waitForHtml(
  window: Window,
  expected: string,
  label = "the page body",
  timeoutMs = WAIT_BUDGET_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 0; Date.now() < deadline; attempt += 1) {
    if (window.document.body.innerHTML.includes(expected)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, WAIT_INTERVAL_MS));
  }
  const html = window.document.body.innerHTML;
  throw new Error(
    `waitForHtml timed out after ${timeoutMs}ms waiting for ${label} to contain ${JSON.stringify(expected)}; `
    + `the body was ${html.length} characters and did not.`,
  );
}

export async function waitForSignal(
  label = "globalThis.__RESUX_TEST_SIGNAL__",
  timeoutMs = WAIT_BUDGET_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 0; Date.now() < deadline; attempt += 1) {
    if ((globalThis as any).__RESUX_TEST_SIGNAL__) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, WAIT_INTERVAL_MS));
  }
  throw new Error(`waitForSignal timed out after ${timeoutMs}ms waiting for ${label} to be set.`);
}

export async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5000,
  label?: string,
): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, WAIT_INTERVAL_MS));
  }
  const source = label ?? predicate.toString().replace(/\s+/g, " ").slice(0, 200);
  throw new Error(`waitForCondition timed out after ${timeoutMs}ms waiting for ${source}.`);
}
