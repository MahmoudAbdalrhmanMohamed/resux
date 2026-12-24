import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { PNG_1X1, startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

// The image fallback used to be the one fetch in the server runtime that skipped assertSafeResuxMediaUrl, and its URL is
// resolved against an origin the request itself supplies through `x-forwarded-host`. So a request could name a loopback,
// private or metadata host as the forwarded host, hand `fallback=/...`, and receive that host's body back as a 200
// image - unauthenticated SSRF with the response relayed. These cases are that request, against a probe server that
// answers with a body no image endpoint should ever return.

let fixture: MediaEndpointFixture;
let probe: ReturnType<typeof createServer>;
let probePort = 0;
const probeHits: string[] = [];

beforeAll(async () => {
  fixture = await startMediaEndpointFixture("image-fallback-ssrf", {
    "public/img/source.png": PNG_1X1,
    "public/img/fallback.png": PNG_1X1,
    "public/notes.txt": "not an image\n",
  });
  probe = createServer((request, response) => {
    probeHits.push(request.url ?? "");
    response.writeHead(200, { "content-type": "image/png" });
    response.end("INTERNAL-SECRET-BODY");
  });
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  probePort = (probe.address() as AddressInfo).port;
});

beforeEach(() => {
  // Each case asserts what its own request caused, not what an earlier one left behind.
  probeHits.length = 0;
});

afterAll(async () => {
  await fixture?.close();
  await new Promise<void>((resolve) => probe?.close(() => resolve()));
});

/**
 * A request whose source loads but cannot be transformed, so the fallback path is the one that runs. The source is
 * absolute and names the fixture's own origin, which is the one loopback address the guard allows (the development
 * carve-out), so the source is not what the guard refuses - the fallback is.
 */
function imageRequest(fallback: string): string {
  const source = encodeURIComponent(`${fixture.base}/notes.txt`);
  return `${fixture.base}/__resux/image?src=${source}&w=64&fallback=${encodeURIComponent(fallback)}`;
}

it("refuses a relative fallback that resolves against the host the request names", async () => {
  const response = await fetch(imageRequest("/secret"), {
    headers: { "x-forwarded-host": `127.0.0.1:${probePort}` },
  });

  // Before the guard, this answered 200 with the probe's body and the fallback header set.
  expect(await response.text()).not.toContain("INTERNAL-SECRET-BODY");
  expect(response.status).not.toBe(200);
  expect(probeHits).toEqual([]);
});

it("refuses an absolute fallback that matches the host the request names", async () => {
  const response = await fetch(imageRequest(`http://127.0.0.1:${probePort}/secret`), {
    headers: { "x-forwarded-host": `127.0.0.1:${probePort}` },
  });

  expect(await response.text()).not.toContain("INTERNAL-SECRET-BODY");
  expect(response.status).not.toBe(200);
  expect(probeHits).toEqual([]);
});

it("refuses a protocol-relative fallback, which the endpoint never accepted", async () => {
  const response = await fetch(imageRequest(`//127.0.0.1:${probePort}/secret`), {
    headers: { "x-forwarded-host": `127.0.0.1:${probePort}` },
  });

  expect(await response.text()).not.toContain("INTERNAL-SECRET-BODY");
  expect(probeHits).toEqual([]);
});

it("still serves the configured same-origin fallback", async () => {
  const response = await fetch(imageRequest("/img/fallback.png"));

  expect(response.status).toBe(200);
  expect(response.headers.get("x-resux-image-fallback")).toBe("1");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG_1X1);
});
