// Real Nitro production-build regression: native h3 routing must not bypass the Resux event contract.
import assert from "node:assert/strict";
import { startBrowserApp } from "./browser-harness.mjs";

const files = {
  "pages/event-contract.vue": "<template><main>Event contract</main></template>",
  "server/api/contract/[id].ts": `export default defineEventHandler(async event => {
    if (event.params.id === "missing") throw createError({ statusCode: 404, statusMessage: "Not found" });
    if (event.params.id === "bad") throw createError({ statusCode: 400, statusMessage: "Bad input" });
    return { path: event.path, method: event.method, query: event.query, params: event.params,
      node: Boolean(event.node.req && event.node.res), body: event.method === "POST" ? await readBody(event) : null };
  });`,
  "server/routes/plain/[id].get.ts": `export default defineEventHandler(event => ({ path: event.path, params: event.params }));`,
  "server/api/explicit.get.ts": `import { createError } from "resuxjs/runtime"; export default defineEventHandler(() => { throw createError({statusCode:409}); });`,
  "server/plugins/contract.ts": `export default defineNitroPlugin(nitroApp => { nitroApp.hooks.hook("request", event => { event.node.res.setHeader("x-contract-plugin", "yes"); }); });`,
};

let app;
try {
  app = await startBrowserApp(files, "event-contract");
  const base = `http://127.0.0.1:${app.port}`;
  const response = await fetch(`${base}/api/contract/one?q=a&q=b`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"hello":"world"}' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-contract-plugin"), "yes");
  assert.deepEqual(await response.json(), { path: "/api/contract/one", method: "POST", query: { q: ["a", "b"] }, params: { id: "one" }, node: true, body: { hello: "world" } });
  assert.equal((await fetch(`${base}/api/contract/missing`)).status, 404);
  assert.equal((await fetch(`${base}/api/contract/bad`)).status, 400);
  assert.equal((await fetch(`${base}/api/explicit`)).status, 409);
  const route = await fetch(`${base}/plain/two`);
  assert.equal(route.status, 200);
  assert.deepEqual(await route.json(), { path: "/plain/two", params: { id: "two" } });
  console.log("All Nitro production event-contract checks passed.");
} finally {
  await app?.close(false);
}
