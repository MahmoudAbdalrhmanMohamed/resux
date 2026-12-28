import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getClientRuntimeSource } from "resuxjs/runtime";
import { nextRuntimeImportQuery, waitForCondition } from "./helpers/runtime-fixtures.js";

// A blocked or missing media chunk must not surface as an uncaught error. The runtime client
// imports media.mjs lazily; here the chunk is simply never written, which is what a 404 or an
// offline CDN looks like to the browser.
describe("client resume loader: managed media chunk failure", () => {
  const rejections: unknown[] = [];
  const recordRejection = (reason: unknown) => {
    rejections.push(reason);
  };

  afterEach(() => {
    process.off("unhandledRejection", recordRejection);
    rejections.length = 0;
    vi.restoreAllMocks();
  });

  it("warns once and keeps the page working when the media chunk cannot load", async () => {
    const tempDir = path.join(os.tmpdir(), `resux-media-chunk-failure-${Date.now()}`);
    await mkdir(tempDir, { recursive: true });
    const runtimeFile = path.join(tempDir, "runtime-client.mjs");
    await writeFile(runtimeFile, getClientRuntimeSource(), "utf8");
    // Deliberately no media.mjs next to the runtime: the dynamic import rejects.

    const window = new Window({ url: "http://localhost/" });
    window.document.body.innerHTML = `
      <div id="__resux"><main><img id="pic" src="/hero.png" alt="Hero"><button id="bump">bump</button></main></div>
    `;

    Object.assign(globalThis, {
      document: window.document,
      window,
      location: window.location,
      history: window.history,
      __RESUX__: {
        route: { path: "/", params: {}, query: {} },
        scopes: {},
        modules: {}
      },
      __RESUX_INSTALLED__: false
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    process.on("unhandledRejection", recordRejection);

    await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);

    const image = window.document.querySelector("#pic") as HTMLImageElement;
    image.dispatchEvent(new window.Event("load", { bubbles: false }));

    await waitForCondition(() => warn.mock.calls.length > 0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("Media chunk failed to load");

    // A second media event retries the load but must not warn again. The window is the assertion: there is no
    // observable for "the retry finished" - the module loader is inside the runtime and exposes nothing to wait on - so
    // a waitFor here would have nothing to wait for. What the 150 ms buys is the chance for a second warning to appear,
    // and the assertion is that none does.
    image.dispatchEvent(new window.Event("load", { bubbles: false }));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(warn).toHaveBeenCalledTimes(1);

    // The document stays intact and nothing was reported as an uncaught error.
    expect(window.document.querySelector("#pic")).toBeTruthy();
    expect(window.document.querySelector("#bump")).toBeTruthy();
    expect(rejections).toHaveLength(0);
  });
});
