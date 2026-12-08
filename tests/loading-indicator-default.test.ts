import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { getBuiltinFrameworkStyleSource } from "resuxjs/runtime";
import { writeClientRuntimeModule, nextRuntimeImportQuery, waitForCondition, waitForHtml } from "./helpers/runtime-fixtures.js";

// A slow click has to show the visitor that something is happening. The default is an attribute the runtime already
// sets on the route container plus built-in CSS that draws from it: no element to create, no timer, no interval, and
// nothing that needs hydration to be correct. A project that wants the determinate bar ships its own element.

type Installed = { window: Window; release: () => void; root: () => Element | null };

const shippedIndicator = `<div data-rx-loading-indicator="true" hidden data-state="idle" aria-live="polite" aria-busy="false" data-duration="2000" data-throttle="0"><div class="rx-loading-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-valuetext="Idle"><span class="rx-loading-progress"></span></div></div>`;

async function installPendingNavigation(
  config: Record<string, unknown> = {},
  extraHtml = "",
): Promise<Installed> {
  const tempDir = path.join(os.tmpdir(), `resux-loading-indicator-${Date.now()}-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  await writeClientRuntimeModule(runtimeFile);

  const window = new Window({ url: "http://localhost/" });
  window.document.body.innerHTML = `
    <div id="__resux">
      <a href="/post/42">Post 42</a>
      <main>Home</main>
    </div>
    ${extraHtml}
  `;

  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  Object.assign(globalThis, {
    document: window.document,
    window,
    location: window.location,
    history: window.history,
    scrollTo: () => undefined,
    fetch: async () => {
      await gate;
      return new Response(
        JSON.stringify({
          html: "<main>Post 42</main>",
          head: { title: "Post 42" },
          payload: {
            route: { path: "/post/42", params: { id: "42" }, query: {} },
            scopes: {},
            modules: {},
            config: { public: { router: config } },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
    __RESUX__: {
      route: { path: "/", params: {}, query: {} },
      scopes: {},
      modules: {},
      config: { public: { router: config } },
    },
    __RESUX_INSTALLED__: false,
  });

  await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
  return {
    window,
    release,
    root: () => window.document.getElementById("__resux"),
  };
}

function clickLink(window: Window): void {
  window.document.querySelector("a")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
}

describe("default loading indicator", () => {
  it("marks the route container while a navigation is in flight", async () => {
    const { window, release, root } = await installPendingNavigation();
    clickLink(window);
    await waitForCondition(() => root()?.getAttribute("data-route-transition") === "loading");
    expect(root()?.getAttribute("aria-busy")).toBe("true");
    release();
    await waitForHtml(window, "<main>Post 42</main>");
    await waitForCondition(() => !root()?.hasAttribute("data-route-transition"));
  });

  it("creates no indicator element, so the browser draws the default from the attribute and the built-in CSS", async () => {
    const { window, release, root } = await installPendingNavigation();
    clickLink(window);
    await waitForCondition(() => root()?.getAttribute("data-route-transition") === "loading");
    expect(window.document.querySelectorAll("[data-rx-loading-indicator]").length).toBe(0);
    release();
    await waitForHtml(window, "<main>Post 42</main>");
    await waitForCondition(() => !root()?.hasAttribute("data-route-transition"));

    const css = getBuiltinFrameworkStyleSource();
    expect(css).toContain('[data-route-transition="loading"]::before');
    expect(css).toContain("@keyframes resux-loading-sweep");
    expect(css).toContain("prefers-reduced-motion");
  });

  it("adopts the indicator a project ships instead of adding a second bar", async () => {
    const { window, release, root } = await installPendingNavigation({}, shippedIndicator);
    clickLink(window);
    await waitForCondition(() => root()?.getAttribute("data-route-transition") === "loading");
    const shipped = window.document.querySelector("[data-rx-loading-indicator]") as HTMLElement;
    expect(window.document.querySelectorAll("[data-rx-loading-indicator]").length).toBe(1);
    expect(shipped.hasAttribute("hidden")).toBe(false);
    expect(shipped.getAttribute("data-state")).not.toBe("idle");
    expect(window.document.documentElement.hasAttribute("data-rx-loading-element")).toBe(true);
    release();
    await waitForHtml(window, "<main>Post 42</main>");
    await waitForCondition(() => !root()?.hasAttribute("data-route-transition"));
  });

  it("creates no indicator element and marks nothing when the project turns it off", async () => {
    const { window, release, root } = await installPendingNavigation({ loadingIndicator: false });
    clickLink(window);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(root()?.hasAttribute("data-route-transition")).toBe(false);
    expect(window.document.querySelector("[data-rx-loading-indicator]")).toBeNull();
    release();
    await waitForHtml(window, "<main>Post 42</main>");
    expect(root()?.hasAttribute("data-route-transition")).toBe(false);
    expect(window.document.querySelector("[data-rx-loading-indicator]")).toBeNull();
  });
});
