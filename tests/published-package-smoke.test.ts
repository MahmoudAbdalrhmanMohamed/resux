import { describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { gzipSync } from "node:zlib";
import { verifyPublishedPackage } from "../scripts/verify-published-package.mjs";

// The publish job reported success while resuxjs@1.10.2 answered 404 for about nine minutes, because it trusted the
// publish step's exit code. This is the check that runs after it: the tarball has to serve, the package inside it has
// to be that version, and the dist-tag has to point at it. Everything here is a local server, so the proof does not
// depend on a real publish and stays in the suite.

/** A minimal tar with one entry, `package/package.json`, wrapped in gzip. */
function tarball(version: string): Buffer {
  const body = Buffer.from(JSON.stringify({ name: "resuxjs", version }), "utf8");
  const header = Buffer.alloc(512);
  header.write("package/package.json", 0, "utf8");
  header.write("0000644\0", 100, "utf8");
  header.write("0000000\0", 108, "utf8");
  header.write("0000000\0", 116, "utf8");
  header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124, "utf8");
  header.write("00000000000\0", 136, "utf8");
  header.write("        ", 148, "utf8");
  header.write("0", 156, "utf8");
  header.write("ustar\0", 257, "utf8");
  header.write("00", 263, "utf8");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "utf8");
  const padding = Buffer.alloc((512 - (body.length % 512)) % 512);
  const end = Buffer.alloc(1024);
  return gzipSync(Buffer.concat([header, body, padding, end]));
}

type Behaviour = {
  /** How many tarball requests answer 404 before the tarball is served. */
  tarball404s?: number;
  tarballVersion?: string;
  distTag?: string;
  /** The version the package document lists under `time`, or null to leave it out. Default: the version is listed. */
  documentVersion?: string | null;
};

async function registry(behaviour: Behaviour): Promise<{ url: string; close: () => Promise<void>; hits: string[] }> {
  const hits: string[] = [];
  let tarballHits = 0;
  const server: Server = createServer((request, response) => {
    const url = request.url ?? "";
    hits.push(url);
    if (url.endsWith(".tgz")) {
      tarballHits += 1;
      if (tarballHits <= (behaviour.tarball404s ?? 0)) {
        response.statusCode = 404;
        response.end("Not found");
        return;
      }
      const body = tarball(behaviour.tarballVersion ?? "1.2.3");
      response.statusCode = 200;
      response.setHeader("content-type", "application/octet-stream");
      response.end(body);
      return;
    }
    if (/^\/resuxjs$/.test(url)) {
      const listed = behaviour.documentVersion === null ? undefined : (behaviour.documentVersion ?? "1.2.3");
      response.statusCode = 200;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ name: "resuxjs", time: listed ? { [listed]: "2026-12-12T14:37:38.211Z" } : {} }));
      return;
    }
    if (url.includes("/-/package/")) {
      response.statusCode = 200;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ latest: behaviour.distTag ?? "1.2.3" }));
      return;
    }
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("the post-publish check", () => {
  it("passes when the tarball serves and the dist-tag points at the version", async () => {
    const server = await registry({});
    try {
      const result = await verifyPublishedPackage({
        name: "resuxjs",
        version: "1.2.3",
        registry: server.url,
        attempts: 3,
        delayMs: 1,
      });
      expect(result.attempts).toBe(1);
    } finally {
      await server.close();
    }
  });

  it("retries while the registry catches up, and passes once the tarball serves", async () => {
    const server = await registry({ tarball404s: 2 });
    try {
      const result = await verifyPublishedPackage({
        name: "resuxjs",
        version: "1.2.3",
        registry: server.url,
        attempts: 5,
        delayMs: 1,
      });
      expect(result.attempts).toBe(3);
    } finally {
      await server.close();
    }
  });

  it("fails naming the URL it tried and how many attempts it made", async () => {
    const server = await registry({ tarball404s: 99 });
    try {
      await expect(
        verifyPublishedPackage({
          name: "resuxjs",
          version: "9.9.9",
          registry: server.url,
          attempts: 3,
          delayMs: 1,
        }),
      ).rejects.toThrow(/resuxjs@9\.9\.9 is not installable after 3 attempts: .*resuxjs-9\.9\.9\.tgz answered HTTP 404/);
    } finally {
      await server.close();
    }
  });

  it("fails when the tarball holds a different version", async () => {
    const server = await registry({ tarballVersion: "1.2.2" });
    try {
      await expect(
        verifyPublishedPackage({ name: "resuxjs", version: "1.2.3", registry: server.url, attempts: 2, delayMs: 1 }),
      ).rejects.toThrow(/tarball holds 1\.2\.2/);
    } finally {
      await server.close();
    }
  });

  it("says the registry has the publish when the document lists the version but the tarball lags", async () => {
    const server = await registry({ tarball404s: 99, documentVersion: "1.2.3" });
    try {
      await expect(
        verifyPublishedPackage({ name: "resuxjs", version: "1.2.3", registry: server.url, attempts: 2, delayMs: 1 }),
      ).rejects.toThrow(/lists resuxjs@1\.2\.3 \(published .*\), so the registry has the publish and has not finished serving the tarball/);
    } finally {
      await server.close();
    }
  });

  it("says the publish never landed when the document does not list the version at all", async () => {
    const server = await registry({ tarball404s: 99, documentVersion: null });
    try {
      await expect(
        verifyPublishedPackage({ name: "resuxjs", version: "1.2.3", registry: server.url, attempts: 2, delayMs: 1 }),
      ).rejects.toThrow(/does not list resuxjs@1\.2\.3 at all, so the publish never landed/);
    } finally {
      await server.close();
    }
  });

  it("fails when the dist-tag never moves to the version, even though the tarball serves", async () => {
    const server = await registry({ distTag: "1.2.2" });
    try {
      await expect(
        verifyPublishedPackage({ name: "resuxjs", version: "1.2.3", registry: server.url, attempts: 2, delayMs: 1 }),
      ).rejects.toThrow(/latest points at 1\.2\.2/);
    } finally {
      await server.close();
    }
  });
});
