import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { getStaticResumeBootstrapSource } from "../src/runtime/resume.js";

// The unified rule: a click is held only when something is already coming for it. On an interaction page that means a
// handler on the click path, which has to run before the navigation. A plain same-origin link is the browser's own
// navigation, because a normal link is not a reason to boot the framework: holding it would download the whole runtime
// before the visitor sees the page they asked for. A link that carries its own intent - a target, a download, a click
// modifier - is never held either, because a held click cannot reproduce what those ask for.
//
// These three cases are the interaction half of the rule. The eager half lives in eager-page-holds-a-link-click.

const bootData = '<script type="application/json" id="__rxb">{"e":["click"],"r":"/__resux/runtime-client.mjs","d":false,"v":false}</script>';

/**
 * The shipped bootstrap with its runtime import replaced, so what a click started is observable: a counter that never
 * settles by default, or a load that rejects or resolves on demand.
 */
function bootstrap(load: "never" | "reject" | "resolve" = "never"): string {
  const replacement = load === "reject"
    ? 'Promise.reject(new Error("runtime chunk 404"))'
    : load === "resolve"
      ? "Promise.resolve({})"
      : "(window.__rxImports=(window.__rxImports||0)+1,new Promise(()=>{}))";
  return getStaticResumeBootstrapSource(false, false, true).replace("import(request)", replacement);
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

  it("does not hold a click with a modifier, which the browser owns", async () => {
    const window = new Window({ url: "http://localhost/shop" });
    try {
      window.document.body.innerHTML = `${bootData}<main><a id="go" href="/cart" data-rx-on-click="add">Cart</a></main>`;
      window.eval(bootstrap());

      const link = window.document.getElementById("go") as Element;
      const event = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true }) as unknown as Event;
      link.dispatchEvent(event);
      await wait(60);

      // Ctrl-click means a new tab. Holding it would swallow that, and the router would not open one.
      expect(event.defaultPrevented).toBe(false);
    } finally {
      window.close();
    }
  });

  it("does not hand a released click to the runtime afterwards", async () => {
    const window = new Window({ url: "http://localhost/shop" });
    try {
      window.document.body.innerHTML = `${bootData}<main><a id="go" href="/cart" data-rx-on-click="add">Cart</a></main>`;
      window.eval(bootstrap().replace("10000", "60000").replace("5000", "60"));

      const handled: Event[] = [];
      (window as unknown as { __RESUX_HANDLE_CLICK__?: (event: Event) => void }).__RESUX_HANDLE_CLICK__ = (event) => {
        handled.push(event);
      };
      const event = press(window, window.document.getElementById("go") as Element);
      await wait(200);
      // The bound released it to the browser; the runtime registering afterwards must not navigate it again.
      window.document.documentElement.dataset.rxResume = "resumed";
      await wait(100);

      expect(handled).toHaveLength(0);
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
  // Two things must also stop a held click from navigating, and both arrive after the click was blocked: a listener that
  // cancels it, and a same-document navigation that makes it stale. Each case holds the click, sets one of those two, and
  // fires the failure marker so the release is attempted with the condition in place.
  it("drops the held navigation when another listener cancels the click", async () => {
    const window = new Window({ url: "http://localhost/shop" });
    try {
      window.document.body.innerHTML = `${bootData}<main><a id="go" href="/cart" data-rx-on-click="add">Cart</a></main>`;
      window.eval(bootstrap().replace("10000", "60").replace("5000", "60000"));
      // Registered after the bootstrap, so it runs after the hold: the app's own cancel, arriving while the click waits.
      window.document.addEventListener("click", (event) => event.preventDefault());

      const event = press(window, window.document.getElementById("go") as Element);
      expect(event.defaultPrevented).toBe(true);

      await wait(300);

      expect(window.document.documentElement.dataset.rxResume).toBe("failed");
      expect(window.location.pathname).toBe("/shop");
    } finally {
      window.close();
    }
  });

  it("drops the held navigation when a same-document navigation supersedes it", async () => {
    const window = new Window({ url: "http://localhost/shop" });
    try {
      window.document.body.innerHTML = `${bootData}<main><a id="go" href="/cart" data-rx-on-click="add">Cart</a></main>`;
      window.eval(bootstrap().replace("10000", "60").replace("5000", "60000"));

      const event = press(window, window.document.getElementById("go") as Element);
      expect(event.defaultPrevented).toBe(true);
      // The page moves on while the click waits: the held destination is stale and must not be visited.
      window.history.pushState({}, "", "/elsewhere");

      await wait(300);

      expect(window.location.pathname).toBe("/elsewhere");
    } finally {
      window.close();
    }
  });
  // The two remaining release paths, each with the others out of reach. The first is the one a broken runtime actually
  // takes: the import rejects, so __rxReportFailure runs and must give the click back rather than only logging.
  it("releases the held click when the runtime load rejects", async () => {
    const window = new Window({ url: "http://localhost/shop" });
    try {
      window.document.body.innerHTML = `${bootData}<main><a id="go" href="/cart" data-rx-on-click="add">Cart</a></main>`;
      // The import rejects at once; the watchdog is ten seconds away and the bound is far away, so only the failure path
      // can release this click.
      window.eval(bootstrap("reject").replace("5000", "60000"));

      const event = press(window, window.document.getElementById("go") as Element);
      expect(event.defaultPrevented).toBe(true);

      await wait(300);

      expect(window.document.documentElement.dataset.rxResume).toBe("failed");
      expect(window.location.pathname).toBe("/cart");
    } finally {
      window.close();
    }
  });

  // A runtime that registers without a click handler must not leave the click where it was: nothing would take it, and
  // the bound would then navigate a page the runtime has already resumed.
  it("navigates natively when the runtime registers without a click handler", async () => {
    const window = new Window({ url: "http://localhost/shop" });
    try {
      window.document.body.innerHTML = `${bootData}<main><a id="go" href="/cart" data-rx-on-click="add">Cart</a></main>`;
      window.eval(bootstrap("resolve"));

      const event = press(window, window.document.getElementById("go") as Element);
      expect(event.defaultPrevented).toBe(true);

      await wait(120);

      expect(window.location.pathname).toBe("/cart");
    } finally {
      window.close();
    }
  });
  // A click an earlier capture listener cancelled is not held, so nothing can later navigate it. The link carries a
  // handler, which is the only kind the hold would take: the handler still gets to run, the navigation does not.
  it("does not hold a click an earlier listener already cancelled", async () => {
    const window = new Window({ url: "http://localhost/shop" });
    try {
      window.document.body.innerHTML = `${bootData}<main><a id="go" href="/cart" data-rx-on-click="add">Cart</a></main>`;
      window.document.addEventListener("click", (event) => event.preventDefault(), true);
      window.eval(bootstrap().replace("10000", "60"));

      press(window, window.document.getElementById("go") as Element);

      await wait(300);

      expect(window.document.documentElement.dataset.rxResume).toBe("failed");
      expect(window.location.pathname).toBe("/shop");
    } finally {
      window.close();
    }
  });
  // A link that carries its own navigation intent is never held: a new tab for target, a download for download. Holding
  // and replaying those cannot reproduce what the link asked for, and the router refuses both anyway.
  it("does not hold a link that carries its own navigation intent", async () => {
    for (const markup of [
      '<a id="go" href="/cart" target="_blank" data-rx-on-click="add">Cart</a>',
      '<a id="go" href="/cart" download data-rx-on-click="add">Cart</a>',
    ]) {
      const window = new Window({ url: "http://localhost/shop" });
      try {
        window.document.body.innerHTML = `${bootData}<main>${markup}</main>`;
        window.eval(bootstrap());

        const event = press(window, window.document.getElementById("go") as Element);

        expect(event.defaultPrevented).toBe(false);
      } finally {
        window.close();
      }
    }
  });
});
