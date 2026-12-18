// Exercise the production Nitro HTTP server, not the in-process handler adapter.
import assert from "node:assert/strict";

const cases = [
  ["tagged-redirect", '({ type: "redirect", to: "/next", statusCode: 307 })', 307, "/next", ""],
  ["tagged-abort", '({ type: "abort", message: "Unauthorized", statusCode: 401 })', 401, null, "Unauthorized"],
  ["web-redirect", 'new Response(null, { status: 307, headers: { location: "/next" } })', 307, "/next", ""],
  ["web-abort", 'new Response("Unauthorized", { status: 401 })', 401, null, "Unauthorized"],
  ["json-redirect", '({ redirect: "/next" })', 200, null, '{"redirect":"/next"}'],
  ["json-abort", '({ abort: true, statusCode: 401 })', 200, null, '{"abort":true,"statusCode":401}'],
  ["forbidden", "false", 403, null, "Forbidden"],
];

export const nitroResponseFixtures = Object.fromEntries(cases.map(([name, result]) => [
  `server/api/bt-results/${name}.get.ts`,
  `export default defineEventHandler(() => ${result});\n`,
]));

export async function checkNitroResponses(port) {
  for (const [name, , status, location, body] of cases) {
    const response = await fetch(`http://127.0.0.1:${port}/api/bt-results/${name}`, {
      redirect: "manual",
      signal: globalThis.AbortSignal.timeout(10_000),
    });
    assert.equal(response.status, status, `${name}: status`);
    assert.equal(response.headers.get("location"), location, `${name}: location`);
    if (name.startsWith("json-")) {
      assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/, `${name}: content type`);
      assert.deepEqual(await response.json(), JSON.parse(body), `${name}: JSON body`);
    } else {
      assert.equal(await response.text(), body, `${name}: body`);
    }
  }
  console.log("[browser:nitro-responses] ok");
}
