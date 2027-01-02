import { describe, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// The browser runs route middleware from the same manifest the server does, and has to make the same decisions: run
// each middleware once, and abort with the same words. It did neither. A middleware that was global and also named on
// the page ran twice on client navigation and once on a server render - a second cookie, a second analytics event -
// and a middleware returning false answered "Navigation aborted" where the server answers "Forbidden", on an error page
// that renders that message.
//
// These probe the two decisions directly: the selection runClientRouteMiddleware iterates, and the abort it hands to
// the error page. Loading a real middleware module would go through a dynamic import, which the probe's evaluation
// context does not provide.

describe("client route middleware", () => {
  it("selects a middleware that is global and also named on the page once", async () => {
    const results = await runClientEngineProbe(`
      const entries = [
        { id: "m1", name: "auth", global: true, handler: async () => {} },
        { id: "m2", name: "log", global: false, handler: async () => {} },
      ];
      const selected = selectClientRouteMiddleware(entries, ["auth"]);
      t("global-and-named is selected once", selected.length === 1, "selected " + selected.length);
      t("it is the same entry", selected[0] && selected[0].id === "m1", JSON.stringify(selected.map((e) => e.id)));
      const withOther = selectClientRouteMiddleware(entries, ["auth", "log"]);
      t("a named middleware still follows the globals", withOther.map((e) => e.id).join(",") === "m1,m2", withOther.map((e) => e.id).join(","));
    `);
    expectAllPass(results);
  });

  it("selects a middleware named twice on the page once", async () => {
    const results = await runClientEngineProbe(`
      const entries = [{ id: "m2", name: "log", global: false, handler: async () => {} }];
      const selected = selectClientRouteMiddleware(entries, ["log", "log"]);
      t("named twice is selected once", selected.length === 1, "selected " + selected.length);
    `);
    expectAllPass(results);
  });

  it("keeps every distinct middleware, globals first, and de-dupes by id rather than by name", async () => {
    const results = await runClientEngineProbe(`
      const entries = [
        { id: "a", name: "ga", global: true, handler: async () => {} },
        { id: "b", name: "gb", global: true, handler: async () => {} },
        { id: "c", name: "n", global: false, handler: async () => {} },
      ];
      const order = selectClientRouteMiddleware(entries, ["n"]).map((e) => e.id).join(",");
      t("globals first, then the named one", order === "a,b,c", order);
      // Two manifest entries that share an id are one middleware, which is the key the server's seen set uses.
      const twins = [
        { id: "same", name: "one", global: true, handler: async () => {} },
        { id: "same", name: "two", global: true, handler: async () => {} },
      ];
      t("one id is one middleware", selectClientRouteMiddleware(twins, []).length === 1,
        "selected " + selectClientRouteMiddleware(twins, []).length);
      t("an unknown name selects nothing", selectClientRouteMiddleware(entries, ["nope"]).length === 2,
        "selected " + selectClientRouteMiddleware(entries, ["nope"]).length);
    `);
    expectAllPass(results);
  });

  it("leaves the abort message to the error page, which fills it from the status code, as a server render does", async () => {
    // A server-rendered abort reaches the error page as serveErrorDocument(statusCode, message), and the page fills an
    // empty message with the status code's reason phrase. Sending our own sentence is what made the browser say
    // "Navigation aborted" for a 403 the server renders as "Forbidden".
    const results = await runClientEngineProbe(`
      const canon = (v) => v && typeof v === "object" && !Array.isArray(v)
        ? "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}"
        : JSON.stringify(v ?? null);
      const forbidden = { type: "abort", statusCode: 403, message: "" };
      t("false aborts with an empty message", canon(normalizeClientMiddlewareResult(false)) === canon(forbidden),
        canon(normalizeClientMiddlewareResult(false)));
      const bare = { type: "abort", statusCode: 404, message: "" };
      t("a bare status code keeps the code and no message",
        canon(normalizeClientMiddlewareResult({ type: "abort", statusCode: 404 })) === canon(bare),
        canon(normalizeClientMiddlewareResult({ type: "abort", statusCode: 404 })));
      const own = { type: "abort", statusCode: 402, message: "Pay up" };
      t("its own message is kept",
        canon(normalizeClientMiddlewareResult({ type: "abort", statusCode: 402, message: "Pay up" })) === canon(own),
        canon(normalizeClientMiddlewareResult({ type: "abort", statusCode: 402, message: "Pay up" })));
    `);
    expectAllPass(results);
  });
});
