import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { PNG_1X1, startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

// The image fallback is fetched with the same rules as the source, because its URL is resolved against an origin the
// request itself supplies through `x-forwarded-host`. Before this, the fallback was the one fetch in the server runtime
// that skipped the media guard: a request could name a loopback, private or metadata host, hand `fallback=/...`, and
// receive that host's body as a 200 image.
//
// Guarding the first URL is not enough on its own, which is what these cases are for: a validated URL that answers 302
// moves the next hop outside the check unless the fetch pins the address it validated and re-validates every hop. So the
// fixture serves a redirect from its own origin (the one loopback address a development server may fetch) to a second
// loopback port and to a link-local address, and the endpoint must refuse to follow either.

let fixture: MediaEndpointFixture;
let probe: ReturnType<typeof createServer>;
let probePort = 0;
const probeHits: string[] = [];
const SECRET = "INTERNAL-SECRET-BODY";

beforeAll(async () => {
  // The probe answers a normal body, a redirect to itself on another path, and an oversized body - the three ways the
  // endpoint could be made to hand back something it should not.
  probe = createServer((request, response) => {
    probeHits.push(request.url ?? "");
    if (request.url === "/oversized") {
      response.writeHead(200, { "content-type": "image/png" });
      response.end(Buffer.alloc(32 * 1024 * 1024 + 1, 0));
      return;
    }
    response.writeHead(200, { "content-type": "image/png" });
    response.end(SECRET);
  });
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  probePort = (probe.address() as AddressInfo).port;

  fixture = await startMediaEndpointFixture(
    "image-fallback-ssrf",
    {
      "public/img/source.png": PNG_1X1,
      "public/img/fallback.png": PNG_1X1,
      "public/notes.txt": "not an image\n",
    },
    {
      beforeBuild: async (root) => {
        const { mkdir, writeFile } = await import("node:fs/promises");
        const path = await import("node:path");
        await mkdir(path.join(root, "server", "api"), { recursive: true });
        // A route on this server's own origin - the one loopback address the carve-out allows - that answers 302 to a
        // second loopback port. Middleware does not run on `/__resux/image`, so the redirect has to come from a route.
        await writeFile(
          path.join(root, "server", "api", "redirect.get.ts"),
          [
            "export default defineEventHandler((event) => {",
            "  setResponseStatus(event, 302);",
            `  setHeader(event, "location", "http://127.0.0.1:${probePort}/secret");`,
            "  return null;",
            "});",
            "",
          ].join("\n"),
        );
      },
    },
  );
});

beforeEach(() => {
  // Each case asserts what its own request caused, not what an earlier one left behind.
  probeHits.length = 0;
});

afterAll(async () => {
  await fixture?.close();
  await new Promise<void>((resolve) => probe?.close(() => resolve()));
});

/** A request whose source loads but cannot be transformed, so the fallback path is the one that runs. */
function imageRequest(fallback: string): string {
  const source = encodeURIComponent(`${fixture.base}/notes.txt`);
  return `${fixture.base}/__resux/image?src=${source}&w=64&fallback=${encodeURIComponent(fallback)}`;
}

it("refuses a relative fallback that resolves against the host the request names", async () => {
  const response = await fetch(imageRequest("/secret"), {
    headers: { "x-forwarded-host": `127.0.0.1:${probePort}` },
  });

  expect(await response.text()).not.toContain(SECRET);
  expect(response.status).not.toBe(200);
  expect(probeHits).toEqual([]);
});

it("refuses an absolute fallback that matches the host the request names", async () => {
  const response = await fetch(imageRequest(`http://127.0.0.1:${probePort}/secret`), {
    headers: { "x-forwarded-host": `127.0.0.1:${probePort}` },
  });

  expect(await response.text()).not.toContain(SECRET);
  expect(response.status).not.toBe(200);
  expect(probeHits).toEqual([]);
});

it("does not follow a redirect from this server's own origin to another loopback port", async () => {
  // The premise first: the route really does answer 302 to the second port. Without this the case would pass on a 404
  // and prove nothing, which is what the middleware version of it did.
  const redirect = await fetch(`${fixture.base}/api/redirect`, { redirect: "manual" });
  expect(redirect.status).toBe(302);
  expect(redirect.headers.get("location")).toBe(`http://127.0.0.1:${probePort}/secret`);

  const response = await fetch(imageRequest("/api/redirect"));

  // The first hop is this server's own origin, which the carve-out allows. The second is another loopback port, and a
  // fetch that validated only the first URL followed it.
  expect(await response.text()).not.toContain(SECRET);
  expect(response.status).not.toBe(200);
  expect(probeHits).toEqual([]);
});

it("refuses a fallback body larger than the source size cap", async () => {
  const response = await fetch(imageRequest(`http://127.0.0.1:${probePort}/oversized`), {
    headers: { "x-forwarded-host": `127.0.0.1:${probePort}` },
  });

  expect(response.status).not.toBe(200);
});

it("still serves the configured same-origin fallback", async () => {
  const response = await fetch(imageRequest("/img/fallback.png"));

  expect(response.status).toBe(200);
  expect(response.headers.get("x-resux-image-fallback")).toBe("1");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG_1X1);
});
