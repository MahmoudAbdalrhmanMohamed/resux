import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { clickRuntimeFixture, installRouteTestRuntime, resetClientRuntimeFixture } from "./helpers/runtime-fixtures.js";

// A client navigation whose route payload answers with an HTTP error is a page the server would not
// render as a payload (a 404 for a stale link, a 500 for a page that throws). A full load of the same
// URL renders the server's error page, so the click falls back to that load rather than leaving the
// reader on the old page with no sign anything happened. The resux:navigation-error event still fires
// first, with the path and the message, so an app can react before the document is replaced.
//
// The fallback is a full document load, so it cannot loop: the server's error page answers, and no
// client navigation runs again from it. A second attempt on the same link neither asks for a payload
// again nor dispatches a second error.
//
// A document load cannot happen in this harness, so the fixture records location.assign instead: the
// call is the fallback, and happy-dom's own anchor navigation is not what these cases measure.
const WAIT_MS = 5000;

async function waitFor(predicate: () => boolean, what: string, timeoutMs = WAIT_MS): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function failedNavigationFixture() {
  resetClientRuntimeFixture();
  const window = new Window({ url: "http://localhost/" });
  window.document.body.innerHTML = `
    <div id="__resux">
      <a id="go" href="/missing">Missing</a>
      <main id="current">Current page</main>
    </div>
  `;
  const loads: string[] = [];
  window.location.assign = ((url: string | URL) => {
    loads.push(String(url));
  }) as typeof window.location.assign;
  const events: Array<{ path?: string; message?: string }> = [];
  window.document.addEventListener("resux:navigation-error", (event) => {
    events.push((event as unknown as { detail: { path?: string; message?: string } }).detail);
  });
  const fetchCalls: string[] = [];
  await installRouteTestRuntime(window, async (input: RequestInfo | URL) => {
    fetchCalls.push(String(input));
    return new Response("<!doctype html><html><body><h1>Not found</h1></body></html>", {
      status: 404,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  });
  return { window, events, fetchCalls, loads };
}

describe("client navigation to a route whose payload fails", () => {
  it("loads the same URL in full and dispatches resux:navigation-error", async () => {
    const { window, events, fetchCalls, loads } = await failedNavigationFixture();

    clickRuntimeFixture(window, "go");
    await waitFor(() => events.length > 0, "resux:navigation-error");

    expect(events).toHaveLength(1);
    expect(events[0]?.path).toBe("/missing");
    expect(events[0]?.message).toBe("Route payload request failed: 404");
    // One payload request for the navigation; the fallback is a document load, not another fetch.
    expect(fetchCalls).toEqual(["/__resux/route?path=%2Fmissing"]);
    await waitFor(() => loads.length > 0, "the fallback document load");
    expect(loads).toEqual(["http://localhost/missing"]);
    // The router rendered nothing itself: the server's error page is what the reader sees.
    expect(window.document.getElementById("current")?.textContent).toBe("Current page");
  }, 60000);

  it("does not re-enter the fallback on a second attempt", async () => {
    const { window, events, fetchCalls, loads } = await failedNavigationFixture();

    clickRuntimeFixture(window, "go");
    await waitFor(() => loads.length > 0, "the fallback document load");
    const fetchesAfterFallback = fetchCalls.length;

    clickRuntimeFixture(window, "go");
    // The window is the assertion, and it is load-bearing: the click listener's "block only" decision for a path the
    // reader is already on is synchronous, but a broken guard would not fetch on the same tick either - the second
    // navigation's payload request lands later. Replacing this with a single macrotask drain was tried and the case
    // still passed with the guard in `resolveNavigationClick` deliberately disabled, which is a weaker test, not a
    // cleaner one. So the wait stays, and it is what gives a second attempt its chance to show up.
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(loads).toHaveLength(1);
    expect(fetchCalls).toHaveLength(fetchesAfterFallback);
    expect(events).toHaveLength(1);
  }, 60000);
});
