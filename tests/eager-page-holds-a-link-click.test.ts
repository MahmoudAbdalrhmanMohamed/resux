import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { getClientRuntimeBootPlan, renderDocument } from "../src/runtime/index.js";
import { createRuntimeResult } from "./runtime-result-fixture.js";

// An eager page loads the runtime as a module, which the browser runs only after it has parsed the document and
// fetched the chunk: on a slow connection that is most of the load. A same-origin link click that lands in that window
// used to be the browser's own navigation, so the page a visitor asked for arrived as a full document load - the one
// case a resumable framework exists to avoid. The script the eager page carries now holds that click and hands it to
// the runtime, which decides and performs the navigation, and lets it go if the runtime never arrives.
//
// These two cases pin the guarantee and its bound: the click is held, and it is never held forever.

const eagerResult = () => createRuntimeResult(
  '<main><a id="go" href="/shop">Shop</a></main>',
  {
    plugins: [{
      id: "p0",
      file: "plugins/app.client.ts",
      mode: "client",
      src: "/__resux/plugins/p0.mjs",
    }],
  },
);

/** The inline classic scripts an eager document carries, in document order. The payload block is JSON, not script. */
function inlineScripts(document: string): string[] {
  return [...document.matchAll(/<script(?![^>]*\btype=)(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1]);
}

function clickLink(window: Window): { event: Event; link: Element } {
  const link = window.document.getElementById("go") as Element;
  const event = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }) as unknown as Event;
  link.dispatchEvent(event);
  return { event, link };
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// The one guard on the eager hold that no test covered. A capture listener registered before the eager script can
// cancel the click on its way in; the hold must leave it alone, because a click the page has already cancelled is not
// one the framework gets to take over. Without the guard the hold blocks it anyway, and the visitor's click ends up
// held for a runtime that was never going to receive it as a navigation.
describe("an eager page and a click another listener already cancelled", () => {
  it("does not hold a click whose default a capture listener prevented first", () => {
    const result = eagerResult();
    const window = new Window({ url: "http://localhost/" });
    try {
      window.document.body.innerHTML = '<a id="go" href="/shop">Shop</a>';
      // Registered before the eager script, so it runs first on the same capture phase.
      window.addEventListener("click", (event) => event.preventDefault(), true);
      for (const source of inlineScripts(renderDocument(result))) window.eval(source);

      const { event } = clickLink(window);

      expect(event.defaultPrevented).toBe(true);
      // The eager hold marks what it takes, and hands the runtime the click it marked. Neither may happen here.
      expect((event as unknown as { __resuxNavigationBlocked?: boolean }).__resuxNavigationBlocked).toBeUndefined();
      expect((event as unknown as { __rxHref?: string }).__rxHref).toBeUndefined();
    } finally {
      window.close();
    }
  });
});

describe("an eager page holds a same-origin link click until the runtime registers", () => {
  it("blocks the native navigation of a click that lands before the runtime", () => {
    const result = eagerResult();
    expect(getClientRuntimeBootPlan(result).mode).toBe("eager");

    const window = new Window({ url: "http://localhost/" });
    try {
      window.document.body.innerHTML = '<a id="go" href="/shop">Shop</a>';
      for (const source of inlineScripts(renderDocument(result))) window.eval(source);

      const { event } = clickLink(window);

      expect(event.defaultPrevented).toBe(true);
    } finally {
      window.close();
    }
  });

  it("hands the held click to the runtime instead of navigating", async () => {
    const window = new Window({ url: "http://localhost/" });
    try {
      window.document.body.innerHTML = '<a id="go" href="/shop">Shop</a>';
      // The hold's bound is shortened so the release path is observable without waiting the real one out.
      const source = inlineScripts(renderDocument(eagerResult()))
        .join("")
        .replace(">3000", ">10");
      window.eval(source);

      const handled: Event[] = [];
      (window as unknown as { __RESUX_HANDLE_CLICK__?: (event: Event) => void }).__RESUX_HANDLE_CLICK__ = (event) => {
        handled.push(event);
      };
      const { event } = clickLink(window);
      // The runtime registers while the click is held: the hold hands it over instead of navigating.
      window.document.documentElement.dataset.rxResume = "resumed";
      await wait(80);

      expect(event.defaultPrevented).toBe(true);
      expect(handled).toHaveLength(1);
      expect(handled[0]).toBe(event);
    } finally {
      window.close();
    }
  });
  it("releases the held click to the browser when the page is marked failed", async () => {
    const window = new Window({ url: "http://localhost/" });
    try {
      window.document.body.innerHTML = '<a id="go" href="/shop">Shop</a>';
      // The bound is moved out of reach, so only the failure marker can release this click. With a short bound the
      // bound itself would release it and the marker could be broken without this case noticing.
      const source = inlineScripts(renderDocument(eagerResult()))
        .join("")
        .replace(">3000", ">60000");
      window.eval(source);

      const { event } = clickLink(window);
      expect(event.defaultPrevented).toBe(true);

      // The runtime never arrives: the failure watch marks the page, and the hold lets the click go rather than
      // leaving a visitor on a page that ignores them.
      window.document.documentElement.dataset.rxResume = "failed";
      await wait(300);

      expect(window.location.pathname).toBe("/shop");
    } finally {
      window.close();
    }
  });
  // The same two guards the interaction bootstrap's hold carries, because this is where a held click waits longest: one
  // a listener cancels after the block, and one whose page moved on under a same-document navigation.
  it("drops the held navigation when another listener cancels the click", async () => {
    const window = new Window({ url: "http://localhost/" });
    try {
      window.document.body.innerHTML = '<a id="go" href="/shop">Shop</a>';
      window.eval(inlineScripts(renderDocument(eagerResult())).join(""));
      // Registered after the script, so it runs after the hold: the app's own cancel, arriving while the click waits.
      window.document.addEventListener("click", (event) => event.preventDefault());

      const { event } = clickLink(window);
      expect(event.defaultPrevented).toBe(true);

      // The runtime never arrives, so the hold releases: the cancel is what must stop the navigation.
      window.document.documentElement.dataset.rxResume = "failed";
      await wait(300);

      expect(window.location.pathname).toBe("/");
    } finally {
      window.close();
    }
  });

  it("drops the held navigation when a same-document navigation supersedes it", async () => {
    const window = new Window({ url: "http://localhost/" });
    try {
      window.document.body.innerHTML = '<a id="go" href="/shop">Shop</a>';
      window.eval(inlineScripts(renderDocument(eagerResult())).join(""));

      const { event } = clickLink(window);
      expect(event.defaultPrevented).toBe(true);
      window.history.pushState({}, "", "/elsewhere");

      window.document.documentElement.dataset.rxResume = "failed";
      await wait(300);

      expect(window.location.pathname).toBe("/elsewhere");
    } finally {
      window.close();
    }
  });
});
