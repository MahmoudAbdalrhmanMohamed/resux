import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { writeClientRuntimeModule, nextRuntimeImportQuery, waitForCondition, waitForHtml } from "./helpers/runtime-fixtures.js";

// A slow click has to show the visitor that something is happening. The cheapest honest shape is an attribute the
// runtime already sets on the route container plus default CSS that draws from it: no element to create, no client
// state to set up, nothing that needs hydration to be correct.

type Installed = { window: Window; release: () => void; root: () => Element | null };

async function installPendingNavigation(config: Record<string, unknown> = {}): Promise<Installed> {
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

  it("finds the indicator the runtime already ships instead of stacking a second one", async () => {
    const { window, release, root } = await installPendingNavigation();
    clickLink(window);
    await waitForCondition(() => root()?.getAttribute("data-route-transition") === "loading");
    expect(window.document.querySelectorAll("[data-rx-loading-indicator]").length).toBe(1);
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
