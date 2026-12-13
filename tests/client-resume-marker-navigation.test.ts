import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { defineComponent, renderApp } from "resuxjs/runtime";
import { writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

// The page element is kept when navigating inside one layout, and only its contents were replaced. A page that opted
// into resume-at-load left data-rx-resume-at-load on that element, so the plain page that followed carried a marker it
// never asked for. Navigating from a resumeAtLoad page to a plain one now drops the marker.
//
// The drop is conditional on the incoming page, not unconditional, so both directions are pinned here: the marker goes
// when the next page did not opt in, and it stays when the next page did. An unconditional removeAttribute would fix
// the reported bug and silently strip the marker from a page that asked for it, which is why the second case exists.

async function waitFor(predicate: () => boolean, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for the client navigation.");
}

/** Renders the client runtime with the two page elements given, navigates from the first to the second, returns the window. */
async function navigateBetweenPages(options: { firstPageAttrs: string; nextPageAttrs: string }): Promise<Window> {
  const tempDir = path.join(os.tmpdir(), `resux-resume-marker-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const runtimeUrl = `${pathToFileURL(runtimeFile).href}?test=${Date.now()}`;
  await writeClientRuntimeModule(runtimeFile);

  const page = defineComponent({
    id: "plain",
    name: "Plain",
    file: "Plain.vue",
    handlers: [],
    async script() {
      return {};
    },
    template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{ type: "text", value: "x" }] }],
  });
  const first = await renderApp({ page, route: { path: "/", params: {}, query: {} } });
  const next = await renderApp({ page, route: { path: "/next", params: {}, query: {} } });

  const layoutOpen = '<div data-rx-layout="default">';
  const firstHtml = `${layoutOpen}<span data-rx-page=""${options.firstPageAttrs}><main id="first">first</main></span></div>`;
  const nextHtml = `${layoutOpen}<span data-rx-page=""${options.nextPageAttrs}><main id="second">second</main></span></div>`;

  const window = new Window({ url: "http://localhost/" });
  window.document.body.innerHTML = `<div id="__resux"><a href="/next">Next</a>${firstHtml}</div>`;
  Object.assign(globalThis, {
    document: window.document,
    window,
    location: window.location,
    history: window.history,
    scrollTo: () => undefined,
    fetch: async () => new Response(JSON.stringify({ html: nextHtml, head: { title: "Next" }, payload: JSON.parse(JSON.stringify(next.payload)) }), { status: 200, headers: { "content-type": "application/json" } }),
    __RESUX__: first.payload,
    __RESUX_INSTALLED__: false,
    __RESUX_GLOBAL_STATE_REFS__: new Map(),
    __RESUX_GLOBAL_STATE_SNAPSHOTS__: new Map(),
  });
  await import(runtimeUrl);

  window.document.querySelector('a[href="/next"]')!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
  await waitFor(() => window.document.querySelector("#second") !== null);
  return window;
}

describe("client navigation and the resume-at-load marker", () => {
  it("does not leave the marker on a page that did not opt in", async () => {
    const window = await navigateBetweenPages({ firstPageAttrs: ' data-rx-resume-at-load="true"', nextPageAttrs: "" });

    expect(window.document.querySelector("[data-rx-page]")?.hasAttribute("data-rx-resume-at-load")).toBe(false);
    expect(window.document.querySelector('[data-rx-resume-at-load="true"]')).toBeNull();
  }, 30000);

  it("keeps the marker when the page navigated to also opted in", async () => {
    const window = await navigateBetweenPages({
      firstPageAttrs: ' data-rx-resume-at-load="true"',
      nextPageAttrs: ' data-rx-resume-at-load="true"',
    });

    expect(window.document.querySelector("#second")).not.toBeNull();
    expect(window.document.querySelector("[data-rx-page]")?.hasAttribute("data-rx-resume-at-load")).toBe(true);
    expect(window.document.querySelector("[data-rx-page]")?.getAttribute("data-rx-resume-at-load")).toBe("true");
  }, 30000);
});
