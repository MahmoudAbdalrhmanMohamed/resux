import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const delegatedUrls: string[] = [];

// The runtime answers a media fetch that carried the visitor's credentials with `no-store`. On a stateless deployment
// this wrapper rewrites the generated-media URL to the transform endpoint and stamps a CDN directive on the answer; it
// used to stamp `public` over whatever the handler had said, which turned a signed-in visitor's protected image into an
// edge-cached response anyone could be served.
vi.mock("../src/server/runtime.js", () => ({
  createResuxNodeHandler: () => (request: any, response: any) => {
    delegatedUrls.push(request.url ?? "");
    response.writeHead(200, {
      "content-type": "image/webp",
      "cache-control": "no-store",
    });
    response.end("ok");
  },
}));

const { createResuxNodeHandler } = await import("../src/node.js");

function createResponse() {
  const headers = new Map<string, unknown>();
  let statusCode = 0;
  let body = "";

  const response: any = {
    setHeader(name: string, value: unknown) {
      headers.set(name.toLowerCase(), value);
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    writeHead(code: number, statusOrHeaders?: string | Record<string, unknown>, maybeHeaders?: Record<string, unknown>) {
      statusCode = code;
      const suppliedHeaders = typeof statusOrHeaders === "string" ? maybeHeaders : statusOrHeaders;
      for (const [name, value] of Object.entries(suppliedHeaders ?? {})) {
        headers.set(name.toLowerCase(), value);
      }
      return response;
    },
    end(value?: string) {
      body = value ?? "";
    },
  };

  return {
    response,
    read() {
      return { headers, statusCode, body };
    },
  };
}

describe("stateless generated media and a handler that refuses caching", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delegatedUrls.length = 0;
    process.env.VERCEL = "1";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("leaves the handler's no-store alone instead of stamping a public CDN directive over it", () => {
    const handler = createResuxNodeHandler();
    const { response, read } = createResponse();
    const request: any = {
      url: "/_resux/generated/images/e456411b.avif?src=%2Fapi%2Fprotected-image&w=1200&cache=1d",
    };

    handler(request, response);

    // The rewrite still happens: the transform is served statelessly, it is just not stored anywhere.
    expect(delegatedUrls).toEqual([
      "/__resux/image?src=%2Fapi%2Fprotected-image&w=1200&cache=1d",
    ]);
    expect(read().statusCode).toBe(200);
    expect(read().headers.get("cache-control")).toBe("no-store");
    expect(read().headers.get("cdn-cache-control")).toBeUndefined();
    expect(read().headers.get("vercel-cdn-cache-control")).toBeUndefined();
  });
});
