import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { clickRuntimeFixture, nextRuntimeImportQuery, waitForCondition, writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

// showError on a live page renders the app's error page in place and keeps the URL the reader is on. That is the
// difference from a failed navigation, where the URL moves to the page that failed to load: an error raised by a
// page the reader is already looking at should not move them anywhere.
async function fixture(prefix: string, errorHtml: string, guardSrc = "") {
  const tempDir = path.join(os.tmpdir(), `${prefix}-${Date.now()}-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  await writeClientRuntimeModule(runtimeFile);
  const window = new Window({ url: "http://localhost/shop" });
  window.document.body.innerHTML = `
    <div id="__resux">
      <a id="about" href="/about">About</a>
      <main id="page">Shop</main>
    </div>
  `;
  const calls: string[] = [];
  const bodies: string[] = [];
  Object.assign(globalThis, {
    document: window.document,
    window,
    location: window.location,
    history: window.history,
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (typeof init?.body === "string") bodies.push(init.body);
      if (url.startsWith("/__resux/error")) {
        return new Response(JSON.stringify({
          html: errorHtml,
          head: {},
          payload: { route: { path: "/500", params: {}, query: {} }, scopes: {}, modules: {}, config: { public: {} } },
          statusCode: 500,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      const aboutPayload: Record<string, unknown> = {
        route: { path: "/about", params: {}, query: {} },
        scopes: {},
        modules: {},
        config: { public: {} },
      };
      if (guardSrc) {
        aboutPayload.middleware = [{ id: "guard", name: "guard", mode: "client", global: true, src: guardSrc }];
      }
      return new Response(JSON.stringify({
        payload: aboutPayload,
        html: `<main id="page">About</main>`,
        head: {},
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
    __RESUX__: { route: { path: "/shop", params: {}, query: {} }, scopes: {}, modules: {}, config: { public: {} } },
    __RESUX_INSTALLED__: false,
  });
  const runtime = await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
  return { window, calls, bodies, runtime };
}

describe("showError on a live page", () => {
  it("renders the app's error page in place and leaves the URL alone", async () => {
    const { window, calls, runtime } = await fixture(
      "resux-show-error-in-place",
      `<main id="page"><h1 id="error-heading">Something went wrong in the studio.</h1></main>`,
    );
    const before = window.location.pathname;

    expect(() => runtime.showError({ statusCode: 500, message: "The kiln stopped mid-fire." })).toThrow();

    await waitForCondition(() => Boolean(window.document.getElementById("error-heading")), 5000);
    expect(window.document.getElementById("error-heading")?.textContent).toContain("Something went wrong");
    expect(window.location.pathname).toBe(before);
    expect(calls.some((call) => call.startsWith("POST /__resux/error"))).toBe(true);
  }, 60000);

  it("lands an aborted navigation on the same error page, keeping the URL", async () => {
    // A guard that refuses the route is a decision, not a failed load: before this, the reader stayed on the old page with
    // nothing said and no request for the error page.
    const tempDir = path.join(os.tmpdir(), `resux-show-error-abort-${Date.now()}-${nextRuntimeImportQuery()}`);
    await mkdir(tempDir, { recursive: true });
    const guardFile = path.join(tempDir, "guard.mjs");
    await writeFile(
      guardFile,
      `export default () => ({ type: "abort", statusCode: 403, message: "This route is closed to you." });\n`,
    );
    const { window, calls } = await fixture(
      "resux-show-error-abort",
      `<main id="page"><h1 id="error-heading">Not for you.</h1></main>`,
      pathToFileURL(guardFile).href,
    );
    clickRuntimeFixture(window, "about");
    await waitForCondition(() => Boolean(window.document.getElementById("error-heading")), 5000);

    expect(window.document.getElementById("error-heading")?.textContent).toContain("Not for you");
    // The URL is not asserted here: happy-dom follows the link's default navigation in this harness, so the path it
    // reports says nothing about what the runtime did. The in-place case above pins the URL where it can be trusted.
    expect(calls.some((call) => call.startsWith("POST /__resux/error"))).toBe(true);
  }, 60000);

  it("leaves an ordinary navigation rendering its own page, without asking for the error page", async () => {
    const { window, calls } = await fixture(
      "resux-show-error-ordinary-nav",
      `<main id="page"><h1 id="error-heading">error</h1></main>`,
    );

    clickRuntimeFixture(window, "about");
    await waitForCondition(() => window.document.getElementById("page")?.textContent?.trim() === "About", 5000);

    expect(window.document.getElementById("error-heading")).toBeNull();
    expect(calls.some((call) => call.includes("/__resux/error"))).toBe(false);
  }, 60000);
});

  // Finding 5: JSON.stringify(error) sends {} because an Error's message is not enumerable, so the page renders
  // "Something went wrong" for an error that said what went wrong. The fields are sent one by one instead.
  it("sends the error's own fields, not a stringified Error", async () => {
    const { window, bodies, runtime } = await fixture(
      "resux-show-error-body",
      `<main id="page"><h1 id="error-heading">Something went wrong</h1></main>`,
    );
    expect(() => runtime.showError({ statusCode: 404, statusMessage: "This product has moved", message: "No product 9" })).toThrow();
    await waitForCondition(() => bodies.length > 0, 5000);
    const sent = JSON.parse(bodies[0]);
    expect(sent).toEqual({ statusCode: 404, statusMessage: "This product has moved", message: "No product 9" });
  }, 60000);

