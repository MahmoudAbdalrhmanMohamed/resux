import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { installRouteTestRuntime, waitForCondition } from "./helpers/runtime-fixtures.js";

// A payload fetched from the previous build is not safe to apply to the page that replaced it, so a build mismatch drops
// everything in flight and on hand. The reload usually hides that: the page goes away before the stale payload lands.
// This case keeps the page alive and resolves the stale payload after the mismatch, which is the state a blocked or slow
// reload leaves a real page in. Without the drop, the stale payload is served and the page renders the other build.
const CURRENT_BUILD = "build-current";
const OTHER_BUILD = "build-other";
const STALE_BUILD = "build-stale";

function payloadResponse(pathname: string, html: string, buildId: string): Response {
  return new Response(
    JSON.stringify({
      payload: {
        route: { path: pathname, params: {}, query: {} },
        scopes: {},
        modules: {},
        config: { public: { __resuxBuildId: buildId } },
      },
      html,
      head: { link: [] },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

const routePathOf = (url: string) => new URL(url, "http://localhost/").searchParams.get("path");

describe("a build mismatch while a route payload is in flight", () => {
  it("does not serve the payload that was in flight when the mismatch fired", async () => {
    const window = new Window({ url: "http://localhost/" });
    window.document.body.innerHTML = `
      <div id="__resux">
        <a id="to-a" href="/a">a</a>
        <a id="to-b" href="/b">b</a>
        <main>home</main>
      </div>
    `;

    let reloads = 0;
    Object.defineProperty(window.location, "reload", {
      value: () => { reloads += 1; },
      configurable: true,
      writable: true,
    });

    // The prefetch for /a is held open so the mismatch can fire while it is still in flight.
    let releaseStaleA: (response: Response) => void = () => undefined;
    const staleA = new Promise<Response>((resolve) => { releaseStaleA = resolve; });
    const aCalls: number[] = [];

    const fetchImpl = (async (input: string | URL | Request) => {
      const path = routePathOf(String(input instanceof Request ? input.url : input));
      if (path === "/a") {
        aCalls.push(aCalls.length + 1);
        // The first request is the one in flight during the mismatch; later ones are the fresh build.
        return aCalls.length === 1 ? staleA : payloadResponse("/a", "<main>fresh-a</main>", CURRENT_BUILD);
      }
      if (path === "/b") return payloadResponse("/b", "<main>b</main>", OTHER_BUILD);
      return payloadResponse("/", "<main>home</main>", CURRENT_BUILD);
    }) as unknown as typeof fetch;

    await installRouteTestRuntime(window, fetchImpl, {
      __RESUX__: {
        route: { path: "/", params: {}, query: {} },
        scopes: {},
        modules: {},
        config: { public: { __resuxBuildId: CURRENT_BUILD } },
      },
    });

    // A hover starts the prefetch for /a, which is what will be in flight.
    window.document.getElementById("to-a")!.dispatchEvent(new window.Event("pointerover", { bubbles: true }));
    await waitForCondition(() => aCalls.length === 1);

    // A navigation whose payload comes from another build fires the mismatch, with the /a request still open.
    window.document.getElementById("to-b")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0, cancelable: true }));
    await waitForCondition(() => reloads === 1);

    // Now the stale payload lands, from the build the page has already left behind.
    releaseStaleA(payloadResponse("/a", "<main>stale-a</main>", STALE_BUILD));
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Navigating to /a has to fetch it again rather than serve what was in flight when the mismatch fired.
    window.document.getElementById("to-a")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0, cancelable: true }));
    // Either the fresh payload renders or the stale one is served and rejected with a second mismatch. Which of those
    // happened is the whole point, so wait for either and then assert: waiting only for the fresh one would report the
    // failure as a timeout rather than as the stale payload being served.
    await waitForCondition(() => reloads > 1 || window.document.body.innerHTML.includes("fresh-a"));

    expect(reloads).toBe(1);
    expect(aCalls.length).toBe(2);
    expect(window.document.body.innerHTML).toContain("fresh-a");
    expect(window.document.body.innerHTML).not.toContain("stale-a");
  }, 30_000);
});
