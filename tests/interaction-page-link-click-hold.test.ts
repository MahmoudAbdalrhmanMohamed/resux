import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { getStaticResumeBootstrapSource } from "../src/runtime/resume.js";

// The unified rule: a click is held only when something is already coming for it. On an interaction page that means a
// handler on the click path, which has to run before the navigation, or a destination the document already asked the
// browser to prefetch. A plain same-origin link is the browser's own navigation, because a normal link is not a reason
// to boot the framework: holding it would download the whole runtime before the visitor sees the page they asked for.
//
// These three cases are the interaction half of the rule. The eager half lives in eager-page-holds-a-link-click.

const bootData = '<script type="application/json" id="__rxb">{"e":["click"],"r":"/__resux/runtime-client.mjs","d":false,"v":false}</script>';

/** The shipped bootstrap with its runtime import replaced by a counter, so "did this click start a load" is observable. */
function bootstrap(): string {
  return getStaticResumeBootstrapSource(false, false)
    .replace("import(request)", "(window.__rxImports=(window.__rxImports||0)+1,new Promise(()=>{}))");
}

function press(window: Window, target: Element): Event {
  const event = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }) as unknown as Event;
  target.dispatchEvent(event);
  return event;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("an interaction page holds a click only when something is already coming for it", () => {
  it("lets a plain same-origin link navigate, and does not start the runtime", async () => {
    const window = new Window({ url: "http://localhost/shop" });
    try {
      window.document.body.innerHTML = `${bootData}<main><a id="go" href="/cart">Cart</a></main>`;
      window.eval(bootstrap());

      const event = press(window, window.document.getElementById("go") as Element);
      await wait(60);

      expect(event.defaultPrevented).toBe(false);
      expect((window as unknown as { __rxImports?: number }).__rxImports ?? 0).toBe(0);
    } finally {
      window.close();
    }
  });

  it("holds a link that carries a handler, because the handler has to run first", async () => {
    const window = new Window({ url: "http://localhost/shop" });
    try {
      window.document.body.innerHTML = `${bootData}<main><a id="go" href="/cart" data-rx-on-click="add">Cart</a></main>`;
      window.eval(bootstrap());

      const event = press(window, window.document.getElementById("go") as Element);
      await wait(60);

      expect(event.defaultPrevented).toBe(true);
      expect((window as unknown as { __rxImports?: number }).__rxImports ?? 0).toBe(1);
    } finally {
      window.close();
    }
  });

  it("holds a link whose destination the document already prefetched", async () => {
    const window = new Window({ url: "http://localhost/shop" });
    try {
      window.document.head.innerHTML = '<link rel="prefetch" href="/cart">';
      window.document.body.innerHTML = `${bootData}<main><a id="go" href="/cart">Cart</a></main>`;
      window.eval(bootstrap());

      const event = press(window, window.document.getElementById("go") as Element);
      await wait(60);

      expect(event.defaultPrevented).toBe(true);
    } finally {
      window.close();
    }
  });
  // A held click used to be a lost click: the bootstrap prevented the navigation, and when the runtime never arrived
  // nothing gave the click back. The page sat there having swallowed it. Two paths release it now - the failure marker
  // and the bound - and each is proved on its own by moving the other one out of reach.
  it("releases the held click to the browser when the page is marked failed", async () => {
    const window = new Window({ url: "http://localhost/shop" });
    try {
      window.document.body.innerHTML = `${bootData}<main><a id="go" href="/cart" data-rx-on-click="add">Cart</a></main>`;
      // The watchdog marks the page failed early; the bound is far away, so only the marker can release this click.
      window.eval(bootstrap().replace("10000", "60").replace("5000", "60000"));

      const event = press(window, window.document.getElementById("go") as Element);
      expect(event.defaultPrevented).toBe(true);
      expect(window.location.pathname).toBe("/shop");

      await wait(300);

      expect(window.document.documentElement.dataset.rxResume).toBe("failed");
      expect(window.location.pathname).toBe("/cart");
    } finally {
      window.close();
    }
  });

  it("releases the held click to the browser at the bound when nothing else happens", async () => {
    const window = new Window({ url: "http://localhost/shop" });
    try {
      window.document.body.innerHTML = `${bootData}<main><a id="go" href="/cart" data-rx-on-click="add">Cart</a></main>`;
      // The bound is 60 ms; the watchdog stays at its real ten seconds, so only the bound can release this click.
      window.eval(bootstrap().replace("5000", "60"));

      const event = press(window, window.document.getElementById("go") as Element);
      expect(event.defaultPrevented).toBe(true);
      expect(window.location.pathname).toBe("/shop");

      await wait(300);

      expect(window.document.documentElement.dataset.rxResume).toBe("pending");
      expect(window.location.pathname).toBe("/cart");
    } finally {
      window.close();
    }
  });
});
