import { chmod, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { respondWithGeneratedMedia } from "../src/server/runtime.js";

// A deploy can give the server a filesystem it cannot write: a hardened container, a distroless image, a function
// runtime that never announced itself through the environment. The generated-media cache is an optimisation, so a
// request that cannot store its result must still be answered - through the transform, statelessly - rather than fail
// with the filesystem's own error. This is the case that produced a 500 on the first cold request before the fix.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await chmod(path.join(root, "public", "_resux", "generated"), 0o755).catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

interface Captured {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function fakeResponse(): { response: any; captured: Captured } {
  const captured: Captured = { status: 0, headers: {}, body: "" };
  const response = {
    writeHead(status: number, headers: Record<string, string>) {
      captured.status = status;
      captured.headers = headers;
      return response;
    },
    end(body?: Buffer | string) {
      captured.body = body ? body.toString() : "";
      return response;
    },
  };
  return { response, captured };
}

describe("a generated-media request on a read-only filesystem", () => {
  it("answers through the transform and says it was not cached", async () => {
    // Mode bits are the permission model on POSIX only: Windows does not make a directory read-only through chmod, so
    // the shape this asserts does not exist there and running it would only prove that. Root ignores the bits too, so
    // the check needs an ordinary user to mean anything.
    if (process.platform === "win32") {
      return;
    }
    if (typeof process.getuid === "function" && process.getuid() === 0) {
      return;
    }
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-readonly-media-"));
    roots.push(root);
    const cacheDirectory = path.join(root, "public", "_resux", "generated");
    await mkdir(cacheDirectory, { recursive: true });
    // The directory the write has to create inside is refused, which is what a read-only mount does.
    await chmod(cacheDirectory, 0o555);

    const filePath = path.join(cacheDirectory, "images", "digest.png");
    const { response, captured } = fakeResponse();
    await respondWithGeneratedMedia(
      response,
      "GET",
      root,
      filePath,
      `${filePath}.meta.json`,
      { body: Buffer.from("transformed-bytes"), contentType: "image/png" },
      3600,
      Date.now(),
      () => ({
        version: 1,
        key: "k",
        createdAt: 0,
        expiresAt: 1,
        originalSource: "/hero.png",
        generatedPath: "images/digest.png",
        transform: { width: 100 },
      }),
    );

    expect(captured.status, "a read-only filesystem must not fail the request").toBe(200);
    expect(captured.headers["x-resux-cache"]).toBe("stateless");
    expect(captured.headers["content-type"]).toBe("image/png");
    expect(captured.body).toBe("transformed-bytes");
    // Nothing was stored, because nothing could be.
    await expect(stat(filePath)).rejects.toThrow();
  });
});
