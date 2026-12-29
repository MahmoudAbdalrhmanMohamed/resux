import { access } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PNG_1X1, startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";
import { createGeneratedImageRoutePath } from "../src/server/runtime.ts";

// A media fetch on the app's own origin carries the visitor's cookie, so on a deployment whose authentication lives in
// the app rather than at the edge the fetched bytes are the visitor's, not the public's. The generated-media cache was
// keyed by the transform alone - source, format and options - so the first signed-in visitor's protected image became
// an entry any later request was answered from with no cookie at all, and the endpoint answered it `public` with a
// year-long max-age, which a shared cache in front would keep for everyone.
//
// The rule this file holds: a fetch that carried a credential leaves nothing another visitor can be answered from, and
// a fetch that carried none caches exactly as it did before. The second half is not optional - a fix that turns the
// cache off would pass the first half and lose the cache.

const SESSION_COOKIE = "session=visitor";
const BYPASS_SECRET = "automation-secret";

function protectedImageRoute(): string {
  return [
    `const png = Buffer.from(${JSON.stringify(PNG_1X1.toString("base64"))}, "base64");`,
    "export default defineEventHandler((event) => {",
    "  const headers = event.node.req.headers;",
    '  const cookie = headers.cookie ?? "";',
    '  const bypass = headers["x-vercel-protection-bypass"] ?? "";',
    `  if (!cookie.includes("session=") && bypass !== ${JSON.stringify(BYPASS_SECRET)}) {`,
    '    return new Response(JSON.stringify({ error: "unauthorized" }), {',
    "      status: 401,",
    '      headers: { "content-type": "application/json; charset=utf-8" },',
    "    });",
    "  }",
    '  return new Response(png, { status: 200, headers: { "content-type": "image/png" } });',
    "});",
    "",
  ].join("\n");
}

let fixture: MediaEndpointFixture;

beforeAll(async () => {
  fixture = await startMediaEndpointFixture(
    "media-credentialed-cache",
    {
      "public/img/source.png": PNG_1X1,
      "server/api/protected-image.get.ts": protectedImageRoute(),
    },
    { siteUrl: "auto" },
  );
}, 180_000);

afterAll(async () => {
  await fixture.close();
});

/** The generated-image URL for a transform, built by the same function the app's own image tags use. */
function generatedImageUrl(source: string, width: number, cache: string): { url: string; diskPath: string } {
  const routePath = createGeneratedImageRoutePath(source, undefined, undefined, { width });
  const query = new URLSearchParams({ src: source, w: String(width), cache });
  return {
    url: `${fixture.base}${routePath}?${query.toString()}`,
    diskPath: path.join(fixture.root, "public", routePath.replace(/^\//, "")),
  };
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

describe("a transform of a source the visitor's credentials were needed for", () => {
  it("answers the signed-in visitor without leaving an entry another request can be served", async () => {
    const { url, diskPath } = generatedImageUrl("/api/protected-image", 64, "1");

    const response = await fetch(url, { headers: { cookie: SESSION_COOKIE } });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("image/");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);

    expect(await exists(diskPath)).toBe(false);
    expect(await exists(`${diskPath}.meta.json`)).toBe(false);

    const cacheControl = response.headers.get("cache-control") ?? "";
    expect(cacheControl).not.toContain("public");
    expect(cacheControl).toMatch(/no-store|private/);
  });

  it("does not answer the same URL for a request with no credential", async () => {
    const { url } = generatedImageUrl("/api/protected-image", 64, "1");

    const response = await fetch(url);
    expect(response.headers.get("x-resux-cache")).not.toBe("hit");
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  it("treats a fetch made with the deployment's bypass secret as credentialed", async () => {
    const previous = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
    process.env.VERCEL_AUTOMATION_BYPASS_SECRET = BYPASS_SECRET;
    try {
      const { url, diskPath } = generatedImageUrl("/api/protected-image", 96, "1");

      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("image/png");
      expect(await exists(diskPath)).toBe(false);
      expect(response.headers.get("cache-control")).not.toContain("public");
    } finally {
      if (previous === undefined) delete process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
      else process.env.VERCEL_AUTOMATION_BYPASS_SECRET = previous;
    }
  });

  it("answers the stateless transform endpoint the same way", async () => {
    const query = new URLSearchParams({ src: "/api/protected-image", w: "64", cache: "1d" });

    const credentialed = await fetch(`${fixture.base}/__resux/image?${query.toString()}`, {
      headers: { cookie: SESSION_COOKIE },
    });
    expect(credentialed.status).toBe(200);
    expect(credentialed.headers.get("cache-control")).not.toContain("public");
  });
});

describe("a transform of a source no credential was sent to", () => {
  it("still writes its cache entry and answers the next request from it", async () => {
    const { url, diskPath } = generatedImageUrl("/img/source.png", 32, "1");

    const first = await fetch(url);
    expect(first.status).toBe(200);
    expect(await exists(diskPath)).toBe(true);
    expect(await exists(`${diskPath}.meta.json`)).toBe(true);

    const second = await fetch(url);
    expect(second.status).toBe(200);
    expect(second.headers.get("x-resux-cache")).toBe("hit");
    expect(second.headers.get("cache-control")).toContain("public");
  });

  it("does not write an entry for a public source when the request carried a cookie", async () => {
    // The cost of the rule, stated rather than hidden: a request that brought a cookie is a fetch the visitor's
    // credentials went with, and this endpoint cannot tell a protected source from a public one without asking the
    // app. So an app that sets any cookie on its image requests keeps no shared entry for its own images, and an app
    // that wants them cached in common serves them without one.
    const { url, diskPath } = generatedImageUrl("/img/source.png", 48, "1");

    const response = await fetch(url, { headers: { cookie: SESSION_COOKIE } });
    expect(response.status).toBe(200);
    expect(await exists(diskPath)).toBe(false);
    expect(response.headers.get("cache-control")).not.toContain("public");
  });
});
