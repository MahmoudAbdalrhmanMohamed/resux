import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchResuxMediaSource } from "../src/security/media-fetch.ts";

// The image fallback now fetches through the same function the source path uses, so what this pins is the property the
// fallback inherits: the address that was validated is the address that is fetched, and every redirect is re-validated
// with the loopback carve-out dropped after the first hop. Without it, a fallback that passes the guard is one 302 away
// from an internal host - which is how the first version of the guard left the hole open.

const hits: string[] = [];
let first: Server;
let second: Server;
let firstPort = 0;
let secondPort = 0;

beforeAll(async () => {
  second = createServer((request, response) => {
    hits.push(request.url ?? "");
    response.writeHead(200, { "content-type": "image/png" });
    response.end("SECOND-HOP-BODY");
  });
  await new Promise<void>((resolve) => second.listen(0, "127.0.0.1", resolve));
  secondPort = (second.address() as AddressInfo).port;

  first = createServer((request, response) => {
    if (request.url === "/to-loopback") {
      response.writeHead(302, { location: `http://127.0.0.1:${secondPort}/secret` });
      response.end();
      return;
    }
    if (request.url === "/to-metadata") {
      response.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
      response.end();
      return;
    }
    if (request.url === "/oversized") {
      response.writeHead(200, { "content-type": "image/png" });
      response.end(Buffer.alloc(1025, 0));
      return;
    }
    if (request.url === "/to-private") {
      response.writeHead(302, { location: "http://10.0.0.1/internal" });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "image/png" });
    response.end("FIRST-HOP-BODY");
  });
  await new Promise<void>((resolve) => first.listen(0, "127.0.0.1", resolve));
  firstPort = (first.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => first?.close(() => resolve()));
  await new Promise<void>((resolve) => second?.close(() => resolve()));
});

describe("fetchResuxMediaSource with the loopback carve-out", () => {
  it("fetches the first hop the carve-out allows", async () => {
    const fetched = await fetchResuxMediaSource(`http://127.0.0.1:${firstPort}/ok`, {
      requestOrigin: `http://127.0.0.1:${firstPort}`,
      accept: "image/*",
      trustedLoopbackPort: firstPort,
    });
    expect(fetched.response.status).toBe(200);
    expect(Buffer.from(fetched.body).toString()).toBe("FIRST-HOP-BODY");
  });

  it("refuses a body larger than the cap it was given", async () => {
    // The endpoint-level case could not prove this: the probe it points at is refused by the host guard before a body is
    // read, so the cap never runs. Here the first hop is allowed, so the cap is the thing that decides.
    await expect(
      fetchResuxMediaSource(`http://127.0.0.1:${firstPort}/oversized`, {
        requestOrigin: `http://127.0.0.1:${firstPort}`,
        accept: "image/*",
        maxBytes: 1024,
        trustedLoopbackPort: firstPort,
      }),
    ).rejects.toThrow(/safety limit/);
  });

  it.each([
    ["another loopback port", "/to-loopback"],
    ["a link-local address", "/to-metadata"],
    ["a private address", "/to-private"],
  ])("refuses a redirect to %s", async (_label, path) => {
    hits.length = 0;
    await expect(
      fetchResuxMediaSource(`http://127.0.0.1:${firstPort}${path}`, {
        requestOrigin: `http://127.0.0.1:${firstPort}`,
        accept: "image/*",
        trustedLoopbackPort: firstPort,
      }),
    ).rejects.toThrow();
    expect(hits).toEqual([]);
  });
});
