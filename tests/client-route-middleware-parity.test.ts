import { describe, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// The browser runs route middleware from the same manifest the server does, and it has to make the same decisions:
// run each middleware once, and abort with the same words. It did neither. A middleware that was global and also
// named on the page ran twice on client navigation and once on a server render - a second cookie, a second analytics
// event - and a middleware returning false answered "Navigation aborted" where the server answers "Forbidden", on an
// error page that renders that message.

describe("client route middleware", () => {
  it("runs a middleware that is global and also named on the page once, as the server does", async () => {
    const results = await runClientEngineProbe(`
      clientMiddlewareById.clear();
      let calls = 0;
      clientMiddlewareById.set("m1", { id: "m1", name: "auth", global: true, handler: async () => { calls += 1; } });
      const payload = { route: { path: "/a", params: {}, query: {} }, pageMeta: { middleware: ["auth"] }, middleware: [] };
      const result = await runClientRouteMiddleware(payload, { path: "/", params: {}, query: {} });
      t("global-and-named runs once", calls === 1, "handler ran " + calls + " time(s)");
      t("global-and-named lets the navigation through", result === null, JSON.stringify(result));
    `);
    expectAllPass(results);
  });

  it("runs a middleware named twice on the page once", async () => {
    const results = await runClientEngineProbe(`
      clientMiddlewareById.clear();
      let calls = 0;
      clientMiddlewareById.set("m2", { id: "m2", name: "log", global: false, handler: async () => { calls += 1; } });
      const payload = { route: { path: "/a", params: {}, query: {} }, pageMeta: { middleware: ["log", "log"] }, middleware: [] };
      await runClientRouteMiddleware(payload, { path: "/", params: {}, query: {} });
      t("named twice runs once", calls === 1, "handler ran " + calls + " time(s)");
    `);
    expectAllPass(results);
  });

  it("still runs distinct middleware, globals first, and still stops at the first that answers", async () => {
    const results = await runClientEngineProbe(`
      clientMiddlewareById.clear();
      const order = [];
      clientMiddlewareById.set("a", { id: "a", name: "ga", global: true, handler: async () => { order.push("ga"); } });
      clientMiddlewareById.set("b", { id: "b", name: "gb", global: true, handler: async () => { order.push("gb"); } });
      clientMiddlewareById.set("c", { id: "c", name: "n", global: false, handler: async () => { order.push("n"); } });
      const payload = { route: { path: "/a", params: {}, query: {} }, pageMeta: { middleware: ["n"] }, middleware: [] };
      await runClientRouteMiddleware(payload, { path: "/", params: {}, query: {} });
      t("globals first, then the named one", order.join(",") === "ga,gb,n", order.join(","));

      clientMiddlewareById.clear();
      let after = 0;
      clientMiddlewareById.set("a", { id: "a", name: "stop", global: true, handler: async () => false });
      clientMiddlewareById.set("b", { id: "b", name: "after", global: false, handler: async () => { after += 1; } });
      const aborted = await runClientRouteMiddleware(
        { route: { path: "/a", params: {}, query: {} }, pageMeta: { middleware: ["after"] }, middleware: [] },
        { path: "/", params: {}, query: {} },
      );
      t("an abort stops the chain", after === 0 && aborted?.type === "abort", "after " + after + " result " + JSON.stringify(aborted));
    `);
    expectAllPass(results);
  });

  it("aborts with the server's words, and reports the reason phrase as the status message", async () => {
    // The server answers a middleware abort through the error page, whose statusMessage comes from the status code and
    // whose message is the middleware's own or, when it named none, the status code's reason phrase.
    const results = await runClientEngineProbe(`
      const canon = (v) => v && typeof v === "object" && !Array.isArray(v)
        ? "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}"
        : JSON.stringify(v ?? null);
      const forbidden = { type: "abort", statusCode: 403, message: "Forbidden", statusMessage: "Forbidden" };
      t("false says Forbidden", canon(normalizeClientMiddlewareResult(false)) === canon(forbidden),
        canon(normalizeClientMiddlewareResult(false)));
      const notFound = { type: "abort", statusCode: 404, message: "Not Found", statusMessage: "Not Found" };
      t("a bare status code takes its reason phrase", canon(normalizeClientMiddlewareResult({ type: "abort", statusCode: 404 })) === canon(notFound),
        canon(normalizeClientMiddlewareResult({ type: "abort", statusCode: 404 })));
      const own = { type: "abort", statusCode: 402, message: "Pay up", statusMessage: "Request Error" };
      t("its own message is kept", canon(normalizeClientMiddlewareResult({ type: "abort", statusCode: 402, message: "Pay up" })) === canon(own),
        canon(normalizeClientMiddlewareResult({ type: "abort", statusCode: 402, message: "Pay up" })));
    `);
    expectAllPass(results);
  });
});
