import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { clickRuntimeFixture, installRouteTestRuntime, resetClientRuntimeFixture } from "./helpers/runtime-fixtures.js";

// A reader who clicks one link and then another has abandoned the first navigation. The runtime guards that with a
// transition token: every await checks it before touching the page, and the first navigation returns without
// rendering, without pushing its history entry and without dispatching an error.
//
// Nothing pinned that. The failure mode if it breaks is worse than the bug it was written for: an error page, or the
// abandoned route's markup, appearing on a navigation the reader already left. So: start a slow navigation, supersede
// it with a fast one, and assert the page shows only the second route and no error was dispatched.
const WAIT_MS = 5000;

async function waitFor(predicate: () => boolean, what: string, timeoutMs = WAIT_MS): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function routeResponse(html: string, path: string): Response {
  return new Response(
    JSON.stringify({
      html,
      head: { title: path },
      payload: { route: { path, params: {}, query: {} }, scopes: {}, modules: {} },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("a superseded client navigation", () => {
  it("shows only the route the reader stayed on, and dispatches no error", async () => {
    resetClientRuntimeFixture();
    const window = new Window({ url: "http://localhost/" });
    window.document.body.innerHTML = `
      <div id="__resux">
        <a id="slow" href="/slow">Slow</a>
        <a id="fast" href="/fast">Fast</a>
        <main id="current">Current page</main>
      </div>
    `;
    const events: unknown[] = [];
    window.document.addEventListener("resux:navigation-error", (event) => {
      events.push((event as unknown as { detail: unknown }).detail);
    });
    const loads: string[] = [];
    window.location.assign = ((url: string | URL) => {
      loads.push(String(url));
    }) as typeof window.location.assign;

    const requested: string[] = [];
    // The abandoned response lands when the test says so. A fixed delay made the case depend on 150 ms being shorter
    // than the 400 ms the test then waited, which is a guess about timing rather than a control over the interleaving
    // the case is about.
    let landSlow!: () => void;
    const slowLanding = new Promise<void>((resolve) => {
      landSlow = resolve;
    });
    await installRouteTestRuntime(window, async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      if (url.includes("%2Fslow")) {
        await slowLanding;
        return routeResponse("<main id=\"slow\">Slow page</main>", "/slow");
      }
      return routeResponse("<main id=\"fast\">Fast page</main>", "/fast");
    });

    clickRuntimeFixture(window, "slow");
    await waitFor(() => requested.some((url) => url.includes("%2Fslow")), "the slow payload request");
    clickRuntimeFixture(window, "fast");
    await waitFor(() => Boolean(window.document.getElementById("fast")), "the fast route to render");
    // Now the abandoned response lands and runs its continuation. The token guard is what decides whether it renders,
    // so the response is released here and the assertion reads the page after it has had its chance.
    landSlow();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(window.document.getElementById("fast")?.textContent).toBe("Fast page");
    expect(window.document.getElementById("slow")).toBeNull();
    expect(events).toEqual([]);
    expect(loads).toEqual([]);
    expect(window.location.pathname).toBe("/fast");
  }, 60000);
});
