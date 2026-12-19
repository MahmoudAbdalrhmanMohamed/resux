import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import { publicAssetRangeResponse, servePublicAssetRange } from "../src/public-assets/serve.js";

const root = mkdtempSync(path.join(tmpdir(), "resux-range-"));
const body = Buffer.from("0123456789abcdefghij", "utf8");
writeFileSync(path.join(root, "clip.mp4"), body);
writeFileSync(path.join(root, "notes.txt"), body);

afterAll(() => rmSync(root, { recursive: true, force: true }));

type Recorded = { status?: number; headers?: Record<string, string>; body: Buffer; headersSent: boolean };

/** An event shaped like the parts of h3 this reads, with a response that records what was written. */
function makeEvent(method: string, range?: string, requestPath = "/clip.mp4"): { event: any; recorded: Recorded } {
  const recorded: Recorded = { body: Buffer.alloc(0), headersSent: false };
  const chunks: Buffer[] = [];
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  sink.on("finish", () => {
    recorded.body = Buffer.concat(chunks);
  });
  // The real end, captured before the response overrides it: calling sink.end() from inside the override recurses.
  const finish = sink.end.bind(sink);
  // h3's event exposes `handled` as a getter with no setter: assigning to it throws, which is what sent every ranged
  // request into the error handler with ERR_HTTP_HEADERS_SENT. This fake has the same shape so a write that tries it
  // fails here too.
  const event = {
    path: requestPath,
    _handled: false,
    get handled() {
      return this._handled || recorded.headersSent;
    },
    node: {
      req: { method, url: requestPath, headers: range ? { range } : {} },
      res: Object.assign(sink, {
        writeHead(status: number, headers?: Record<string, string>) {
          recorded.status = status;
          recorded.headers = headers;
          recorded.headersSent = true;
        },
        end() {
          recorded.body = Buffer.concat(chunks);
          finish();
        },
      }),
    },
  };
  return { event, recorded };
}

/** Waits for the stream to finish, so a piped body is compared whole rather than half-written. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe("servePublicAssetRange", () => {
  it("answers a single range with 206, the range headers and those bytes", async () => {
    const { event, recorded } = makeEvent("GET", "bytes=2-6");
    expect(servePublicAssetRange(event, { roots: [root] })).toBe(true);
    await settle();
    expect(recorded.status).toBe(206);
    expect(recorded.headers?.["content-range"]).toBe("bytes 2-6/20");
    expect(recorded.headers?.["accept-ranges"]).toBe("bytes");
    expect(recorded.headers?.["content-length"]).toBe("5");
    expect(recorded.headers?.["content-type"]).toBe("video/mp4");
    expect(recorded.body.toString()).toBe("23456");
    expect(event.handled).toBe(true);
  });

  it("answers an unsatisfiable range with 416 and the size, and no body", async () => {
    const { event, recorded } = makeEvent("GET", "bytes=999-");
    expect(servePublicAssetRange(event, { roots: [root] })).toBe(true);
    await settle();
    expect(recorded.status).toBe(416);
    expect(recorded.headers?.["content-range"]).toBe("bytes */20");
    expect(recorded.body).toHaveLength(0);
  });

  it("answers a HEAD with the range headers and no body", async () => {
    const { event, recorded } = makeEvent("HEAD", "bytes=0-3");
    expect(servePublicAssetRange(event, { roots: [root] })).toBe(true);
    await settle();
    expect(recorded.status).toBe(206);
    expect(recorded.headers?.["content-length"]).toBe("4");
    expect(recorded.body).toHaveLength(0);
  });

  it("leaves a request without a range to the static handler", async () => {
    const { event, recorded } = makeEvent("GET");
    expect(servePublicAssetRange(event, { roots: [root] })).toBe(false);
    expect(recorded.status).toBeUndefined();
    expect(event.handled).toBe(false);
  });

  it("leaves a range it cannot honour precisely to the static handler", async () => {
    for (const header of ["bytes=0-1,4-5", "items=0-1", "bytes=abc"]) {
      const { event, recorded } = makeEvent("GET", header);
      expect(servePublicAssetRange(event, { roots: [root] })).toBe(false);
      expect(recorded.status).toBeUndefined();
    }
  });

  it("leaves anything that is not a public file to the static handler", async () => {
    const { event } = makeEvent("GET", "bytes=0-1", "/missing.mp4");
    expect(servePublicAssetRange(event, { roots: [root] })).toBe(false);
    const traversal = makeEvent("GET", "bytes=0-1", "/../package.json");
    expect(servePublicAssetRange(traversal.event, { roots: [root] })).toBe(false);
  });

  it("leaves a method other than GET or HEAD to the static handler", async () => {
    const { event } = makeEvent("POST", "bytes=0-1");
    expect(servePublicAssetRange(event, { roots: [root] })).toBe(false);
  });

  it("serves identity bytes for a type the build also compresses", async () => {
    const { event, recorded } = makeEvent("GET", "bytes=0-4", "/notes.txt");
    expect(servePublicAssetRange(event, { roots: [root] })).toBe(true);
    await settle();
    expect(recorded.headers?.["content-encoding"]).toBeUndefined();
    expect(recorded.body.toString()).toBe("01234");
  });
});

describe("publicAssetRangeResponse", () => {
  const read = async (response: Response | undefined) => ({
    status: response?.status,
    headers: response ? Object.fromEntries(response.headers.entries()) : undefined,
    body: response?.body ? Buffer.from(await response.arrayBuffer()).toString() : "",
  });

  it("returns the ranged bytes as a response h3 can send itself", async () => {
    const { event } = makeEvent("GET", "bytes=2-6");
    const result = await read(publicAssetRangeResponse(event, { roots: [root] }));

    expect(result.status).toBe(206);
    expect(result.headers?.["content-range"]).toBe("bytes 2-6/20");
    expect(result.headers?.["accept-ranges"]).toBe("bytes");
    expect(result.headers?.["content-length"]).toBe("5");
    expect(result.headers?.["content-type"]).toBe("video/mp4");
    expect(result.body).toBe("23456");
  });

  it("returns a 416 with the size for a range past the end", async () => {
    const { event } = makeEvent("GET", "bytes=999-");
    const result = await read(publicAssetRangeResponse(event, { roots: [root] }));

    expect(result.status).toBe(416);
    expect(result.headers?.["content-range"]).toBe("bytes */20");
    expect(result.body).toBe("");
  });

  it("returns a HEAD response with the range headers and no body", async () => {
    const { event } = makeEvent("HEAD", "bytes=0-3");
    const result = await read(publicAssetRangeResponse(event, { roots: [root] }));

    expect(result.status).toBe(206);
    expect(result.headers?.["content-length"]).toBe("4");
    expect(result.body).toBe("");
  });

  it("returns nothing for a request it does not answer, so nitro keeps it", () => {
    expect(publicAssetRangeResponse(makeEvent("GET").event, { roots: [root] })).toBeUndefined();
    expect(publicAssetRangeResponse(makeEvent("GET", "bytes=0-1,3-4").event, { roots: [root] })).toBeUndefined();
    expect(publicAssetRangeResponse(makeEvent("GET", "bytes=0-1", "/missing.mp4").event, { roots: [root] })).toBeUndefined();
    expect(publicAssetRangeResponse(makeEvent("POST", "bytes=0-1").event, { roots: [root] })).toBeUndefined();
  });
});
