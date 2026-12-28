import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PNG_1X1, startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";
import { fetchResuxMediaSource } from "../src/security/media-fetch.ts";

// A deployment behind authentication answers an unauthenticated request for its own files with a login page: Vercel's
// preview protection does exactly that, and so does a staging basic-auth. The media endpoints fetch the app's own
// origin, so on such a deployment the source bytes were an HTML login page, sharp refused them, and the endpoint answered
// 501 to a visitor who could see the page perfectly well. Production is public, which is why only previews showed it.
//
// The fix carries the visitor's own credentials to the app's own origin and nowhere else: the cookie header the browser
// sent, and the deployment's automation bypass secret when the platform issued one. The second half matters as much as
// the first - a source that redirects to another site must not take the visitor's cookies with it.

const PUBLIC_IP = "93.184.216.34";

interface RecordedHop {
  url: string;
  headers: Record<string, string>;
}

/** A fetch that records what each hop was sent and answers with the given responses, in order. */
function recordingFetch(responses: Array<() => Response>): { fetch: typeof globalThis.fetch; hops: RecordedHop[] } {
  const hops: RecordedHop[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    hops.push({
      url: String(input),
      headers: { ...((init?.headers ?? {}) as Record<string, string>) },
    });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected hop: ${String(input)}`);
    return next();
  }) as typeof globalThis.fetch;
  return { fetch: fetchImpl, hops };
}

function redirectTo(location: string): () => Response {
  return () => new Response(null, { status: 302, headers: { location } });
}

function image(): () => Response {
  return () => new Response(PNG_1X1, { status: 200, headers: { "content-type": "image/png" } });
}

const resolvingDependencies = {
  resolveAddresses: async () => [PUBLIC_IP],
};

describe("a media source fetch and the credentials it may carry", () => {
  it("sends the request's cookie and the bypass secret to the app's own origin", async () => {
    const { fetch, hops } = recordingFetch([image()]);
    await fetchResuxMediaSource(
      new URL("https://store.example/images/hero.webp"),
      {
        requestOrigin: "https://store.example",
        maxBytes: 1024 * 1024,
        cookie: "_vercel_jwt=visitor",
        bypassSecret: "automation-secret",
      },
      { ...resolvingDependencies, fetch },
    );

    expect(hops).toHaveLength(1);
    expect(hops[0]?.headers.cookie).toBe("_vercel_jwt=visitor");
    expect(hops[0]?.headers["x-vercel-protection-bypass"]).toBe("automation-secret");
  });

  it("holds them back from a redirect to another origin", async () => {
    const { fetch, hops } = recordingFetch([
      redirectTo("https://cdn.other.example/hero.webp"),
      image(),
    ]);
    await fetchResuxMediaSource(
      new URL("https://store.example/images/hero.webp"),
      {
        requestOrigin: "https://store.example",
        maxBytes: 1024 * 1024,
        cookie: "_vercel_jwt=visitor",
        bypassSecret: "automation-secret",
      },
      { ...resolvingDependencies, fetch },
    );

    expect(hops).toHaveLength(2);
    expect(hops[0]?.headers.cookie).toBe("_vercel_jwt=visitor");
    expect(hops[1]?.url).toBe("https://cdn.other.example/hero.webp");
    expect(hops[1]?.headers.cookie).toBeUndefined();
    expect(hops[1]?.headers["x-vercel-protection-bypass"]).toBeUndefined();
  });

  it("sends nothing to a source that is not the app's own origin", async () => {
    const { fetch, hops } = recordingFetch([image()]);
    await fetchResuxMediaSource(
      new URL("https://images.other.example/hero.webp"),
      {
        requestOrigin: "https://store.example",
        maxBytes: 1024 * 1024,
        cookie: "_vercel_jwt=visitor",
        bypassSecret: "automation-secret",
      },
      { ...resolvingDependencies, fetch },
    );

    expect(hops[0]?.headers.cookie).toBeUndefined();
    expect(hops[0]?.headers["x-vercel-protection-bypass"]).toBeUndefined();
  });
});

// The same two rules through the real endpoint: a route on the app's own origin that answers the way a protected
// deployment does - the login page without credentials, the image with them.
const LOGIN_PAGE = "<!doctype html><html><body>Protected by deployment authentication</body></html>";

function protectedRouteSource(): string {
  return [
    `const png = Buffer.from(${JSON.stringify(PNG_1X1.toString("base64"))}, "base64");`,
    "export default defineEventHandler((event) => {",
    '  const headers = event.node.req.headers;',
    '  const cookie = headers.cookie ?? "";',
    '  const bypass = headers["x-vercel-protection-bypass"] ?? "";',
    '  if (!cookie.includes("_vercel_jwt=") && bypass !== "automation-secret") {',
    `    return new Response(${JSON.stringify(LOGIN_PAGE)}, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });`,
    "  }",
    '  return new Response(png, { status: 200, headers: { "content-type": "image/png" } });',
    "});",
    "",
  ].join("\n");
}

let fixture: MediaEndpointFixture;

beforeAll(async () => {
  fixture = await startMediaEndpointFixture(
    "media-same-origin-credentials",
    {
      "public/img/source.png": PNG_1X1,
      "server/api/behind-protection.get.ts": protectedRouteSource(),
    },
    { siteUrl: "auto" },
  );
}, 180_000);

afterAll(async () => {
  await fixture.close();
});

function imageEndpointUrl(): string {
  const source = encodeURIComponent("/api/behind-protection");
  return `${fixture.base}/__resux/image?src=${source}&w=64&h=64`;
}

describe("the image endpoint on a deployment that requires credentials", () => {
  it("serves the image to a visitor who carries the cookie", async () => {
    const response = await fetch(imageEndpointUrl(), {
      headers: { cookie: "_vercel_jwt=visitor" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("image/");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it("answers 501 when neither the visitor nor the deployment has a credential", async () => {
    const response = await fetch(imageEndpointUrl());
    // The source was the login page, so the transform had nothing to transform - the shape the preview showed.
    expect(response.status).toBe(501);
    expect(await response.json()).toEqual({
      error: "Image transform failed. Verify source format and requested modifiers.",
    });
  });

  it("serves the image to a build with no session when the bypass secret is configured", async () => {
    const previous = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
    process.env.VERCEL_AUTOMATION_BYPASS_SECRET = "automation-secret";
    try {
      const response = await fetch(imageEndpointUrl());
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("image/png");
    } finally {
      if (previous === undefined) delete process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
      else process.env.VERCEL_AUTOMATION_BYPASS_SECRET = previous;
    }
  });
});
