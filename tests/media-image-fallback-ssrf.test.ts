import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { PNG_1X1, startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

// The image fallback is fetched with the same rules as the source, because its URL is resolved against an origin the
// request itself supplies through `x-forwarded-host`. Before this, the fallback was the one fetch in the server runtime
// that skipped the media guard: a request could name a loopback, private or metadata host, hand `fallback=/...`, and
// receive that host's body as a 200 image.
//
// Guarding the first URL is not enough on its own: a validated URL that answers 302 moves the next hop outside the check
// unless the fetch pins the address it validated and re-validates every hop. And an app that states its own origin
// (`siteUrl`) must not resolve anything against a header at all.

let fixture: MediaEndpointFixture;
let configured: MediaEndpointFixture;
let probe: ReturnType<typeof createServer>;
let probePort = 0;
const probeHits: string[] = [];
const SECRET = "INTERNAL-SECRET-BODY";
// Written by the redirect route when it runs, so a case can assert the server never fetched its own route.
const hitsFile = path.join(os.tmpdir(), `resux-redirect-hits-${process.pid}-${Date.now()}.log`);

const files = {
  "public/img/source.png": PNG_1X1,
  "public/img/fallback.png": PNG_1X1,
  "public/notes.txt": "not an image\n",
};

/** A route on the server's own origin that answers 302 to a second loopback port. */
async function writeRedirectRoute(root: string): Promise<void> {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const path = await import("node:path");
  await mkdir(path.join(root, "server", "api"), { recursive: true });
  await writeFile(
    path.join(root, "server", "api", "redirect.get.ts"),
    [
      'import { appendFile } from "node:fs/promises";',
      "export default defineEventHandler(async (event) => {",
      `  await appendFile(${JSON.stringify(hitsFile)}, "hit\\n");`,
      "  setResponseStatus(event, 302);",
      `  setHeader(event, "location", "http://127.0.0.1:${probePort}/secret");`,
      "  return null;",
      "});",
      "",
    ].join("\n"),
  );
}

beforeAll(async () => {
  probe = createServer((request, response) => {
    probeHits.push(request.url ?? "");
    response.writeHead(200, { "content-type": "image/png" });
    response.end(SECRET);
  });
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  probePort = (probe.address() as AddressInfo).port;

  // No stated origin: the request-derived origin applies, and the guard is what refuses an internal host.
  fixture = await startMediaEndpointFixture("image-fallback-ssrf", files, {
    siteUrl: "none",
    beforeBuild: writeRedirectRoute,
  });
  // The app states its own origin, which is the shape a deployment should use: nothing a request carries can move it.
  configured = await startMediaEndpointFixture("image-fallback-ssrf-configured", files, {
    siteUrl: "auto",
    beforeBuild: writeRedirectRoute,
  });
});

beforeEach(() => {
  // Each case asserts what its own request caused, not what an earlier one left behind.
  probeHits.length = 0;
});

afterAll(async () => {
  await fixture?.close();
  await configured?.close();
  await new Promise<void>((resolve) => probe?.close(() => resolve()));
});

/** A request whose source loads but cannot be transformed, so the fallback path is the one that runs. */
function imageRequest(base: string, fallback: string): string {
  const source = encodeURIComponent(`${base}/notes.txt`);
  return `${base}/__resux/image?src=${source}&w=64&fallback=${encodeURIComponent(fallback)}`;
}

it("refuses a relative fallback that resolves against the host the request names", async () => {
  const response = await fetch(imageRequest(fixture.base, "/secret"), {
    headers: { "x-forwarded-host": `127.0.0.1:${probePort}` },
  });

  expect(await response.text()).not.toContain(SECRET);
  expect(response.status).not.toBe(200);
  expect(probeHits).toEqual([]);
});

it("refuses an absolute fallback that matches the host the request names", async () => {
  const response = await fetch(imageRequest(fixture.base, `http://127.0.0.1:${probePort}/secret`), {
    headers: { "x-forwarded-host": `127.0.0.1:${probePort}` },
  });

  expect(await response.text()).not.toContain(SECRET);
  expect(response.status).not.toBe(200);
  expect(probeHits).toEqual([]);
});

it("does not fetch this server's own origin from a fallback in production", async () => {
  // The premise first: the route really does answer 302 to the second port, so a pass cannot come from a 404.
  const redirect = await fetch(`${fixture.base}/api/redirect`, { redirect: "manual" });
  expect(redirect.status).toBe(302);
  expect(redirect.headers.get("location")).toBe(`http://127.0.0.1:${probePort}/secret`);
  await rm(hitsFile, { force: true });

  const response = await fetch(imageRequest(fixture.base, "/api/redirect"));

  expect(await response.text()).not.toContain(SECRET);
  expect(response.status).not.toBe(200);
  expect(existsSync(hitsFile)).toBe(false);
  expect(probeHits).toEqual([]);
});

it("names the reason a same-origin source is refused when the app states no origin", async () => {
  const response = await fetch(`${fixture.base}/__resux/image?src=%2Fimg%2Fsource.png&w=64`);

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "Media source resolves to a local or private network target." });
});

it("ignores a host the request names when the app states its own origin", async () => {
  const response = await fetch(imageRequest(configured.base, `http://127.0.0.1:${probePort}/secret`), {
    headers: { "x-forwarded-host": `127.0.0.1:${probePort}`, "x-forwarded-proto": "http" },
  });

  expect(await response.text()).not.toContain(SECRET);
  expect(response.status).not.toBe(200);
  expect(probeHits).toEqual([]);
});

it("does not follow a redirect from the configured origin to another loopback port", async () => {
  await rm(hitsFile, { force: true });

  const response = await fetch(imageRequest(configured.base, "/api/redirect"));

  // The first hop is the app's own origin, which its configured origin allows. The second is another loopback port,
  // and a fetch that validated only the first URL followed it.
  expect(await response.text()).not.toContain(SECRET);
  expect(response.status).not.toBe(200);
  expect(existsSync(hitsFile)).toBe(true);
  expect(probeHits).toEqual([]);
});

it("still serves the configured same-origin fallback", async () => {
  const response = await fetch(imageRequest(configured.base, "/img/fallback.png"));

  expect(response.status).toBe(200);
  expect(response.headers.get("x-resux-image-fallback")).toBe("1");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG_1X1);
});
