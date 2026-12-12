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

async function waitFor(predicate: () => boolean, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for the client navigation.");
}

describe("client navigation between a resume-at-load page and a plain page", () => {
  it("does not leave the resume-at-load marker on the plain page", async () => {
    const tempDir = path.join(os.tmpdir(), `resux-resume-marker-${Date.now()}`);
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
    const firstHtml = `${layoutOpen}<span data-rx-page="" data-rx-resume-at-load="true"><main id="first">first</main></span></div>`;
    const nextHtml = `${layoutOpen}<span data-rx-page=""><main id="second">second</main></span></div>`;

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

    expect(window.document.querySelector("[data-rx-page]")?.hasAttribute("data-rx-resume-at-load")).toBe(true);
    window.document.querySelector('a[href="/next"]')!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
    await waitFor(() => window.document.querySelector("#second") !== null);

    expect(window.document.querySelector("[data-rx-page]")?.hasAttribute("data-rx-resume-at-load")).toBe(false);
    expect(window.document.querySelector('[data-rx-resume-at-load="true"]')).toBeNull();
  }, 30000);
});
