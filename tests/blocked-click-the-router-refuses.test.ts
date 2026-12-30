import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { createRouteTestResponse, installRouteTestRuntime } from "./helpers/runtime-fixtures.js";

// A click the resume bootstrap blocked, and the router then declines, has to end somewhere. The router refuses more
// shapes than the bootstrap can know about - a hash-only href, a path it does not own, an element inside the link it
// ignores - and by the time it refuses, the native navigation is already prevented. The runtime gives that click back to
// the browser at the anchor's href, once, whether or not the link carries a handler.
//
// These cases emulate the bootstrap's block (preventDefault plus the block mark it sets) and then check where the click
// ended. Without the restore, nothing moves at all: no assign, no push, no fetch.

async function install(body: string) {
  const window = new Window({ url: "http://localhost/shop" });
  window.document.body.innerHTML = body;
  const fetches: string[] = [];
  await installRouteTestRuntime(window, (async (input: unknown) => {
    fetches.push(String(input));
    return createRouteTestResponse("/shop", "<main>shop</main>", []);
  }) as unknown as typeof fetch);
  return { window, fetches };
}

function blockedClick(window: Window, selector: string): Event {
  const anchor = window.document.querySelector(selector) as Element;
  const event = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }) as unknown as Event;
  event.preventDefault();
  (event as unknown as { __resuxNavigationBlocked: boolean }).__resuxNavigationBlocked = true;
  anchor.dispatchEvent(event);
  return event;
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));

describe("a blocked click the router will not navigate goes back to the browser", () => {
  it("ends at the anchor's href for a hash-only link", async () => {
    const { window } = await install('<main><a id="go" href="#top">top</a><div id="top">top</div></main>');
    try {
      const event = blockedClick(window, "#go");
      await settle();
      expect((event as unknown as { __resuxNavigationRestored?: boolean }).__resuxNavigationRestored).toBe(true);
      expect(window.location.hash).toBe("#top");
    } finally {
      window.close();
    }
  });

  it("ends at the anchor's href for a link with a handler on it", async () => {
    const { window } = await install('<main><a id="go" href="#top" data-rx-on-click="s0:c0:go">top</a></main>');
    try {
      const event = blockedClick(window, "#go");
      await settle();
      expect((event as unknown as { __resuxNavigationRestored?: boolean }).__resuxNavigationRestored).toBe(true);
      expect(window.location.hash).toBe("#top");
    } finally {
      window.close();
    }
  });

  it("ends at the anchor's href for a path the router does not own", async () => {
    const { window } = await install('<main><a id="go" href="/api/thing">api</a></main>');
    try {
      const event = blockedClick(window, "#go");
      await settle();
      expect((event as unknown as { __resuxNavigationRestored?: boolean }).__resuxNavigationRestored).toBe(true);
      expect(window.location.pathname).toBe("/api/thing");
    } finally {
      window.close();
    }
  });

  it("ends at the anchor's href for a path the router does not own, with a handler on the link", async () => {
    const { window } = await install('<main><a id="go" href="/api/thing" data-rx-on-click="s0:c0:go">api</a></main>');
    try {
      const event = blockedClick(window, "#go");
      await settle();
      expect((event as unknown as { __resuxNavigationRestored?: boolean }).__resuxNavigationRestored).toBe(true);
      expect(window.location.pathname).toBe("/api/thing");
    } finally {
      window.close();
    }
  });

  it("does not navigate a click the page never blocked", async () => {
    const { window } = await install('<main><a id="go" href="/api/thing">api</a></main>');
    try {
      const anchor = window.document.querySelector("#go") as Element;
      const event = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }) as unknown as Event;
      anchor.dispatchEvent(event);
      await settle();
      // No block mark, so the runtime leaves it alone: no restore, and the click stays the browser's own.
      expect((event as unknown as { __resuxNavigationRestored?: boolean }).__resuxNavigationRestored).toBe(undefined);
    } finally {
      window.close();
    }
  });
});
