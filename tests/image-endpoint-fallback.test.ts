import { afterAll, beforeAll, expect, it } from "vitest";
import { PNG_1X1, startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

let fixture: MediaEndpointFixture;

beforeAll(async () => {
  // The app states its own origin, so the media path resolves a same-origin source and fallback from configuration. That
  // is the shape these cases are about: the mechanism, in production, without a carve-out standing in for an origin.
  fixture = await startMediaEndpointFixture("image-fallback", {
    "public/img/source.png": PNG_1X1,
    "public/img/fallback.png": PNG_1X1,
    "public/notes.txt": "not an image\n",
  }, { siteUrl: "auto" });
});

afterAll(async () => {
  await fixture.close();
});

it("carries the configured fallback on the transform request", async () => {
  const html = await (await fetch(`${fixture.base}/`)).text();
  expect(html).toContain("fallback=%2Fimg%2Ffallback.png");
});

it("answers a missing source with the fallback instead of an error", async () => {
  const response = await fetch(
    `${fixture.base}/__resux/image?src=%2Fimg%2Fmissing.png&w=64&fallback=%2Fimg%2Ffallback.png`,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("x-resux-image-fallback")).toBe("1");
  expect(response.headers.get("cache-control")).toContain("max-age=60");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG_1X1);
});

it("answers a failed transform with the fallback instead of an error", async () => {
  const response = await fetch(
    `${fixture.base}/__resux/image?src=%2Fnotes.txt&w=64&fallback=%2Fimg%2Ffallback.png`,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("x-resux-image-fallback")).toBe("1");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG_1X1);
});

it("refuses a fallback on another origin and keeps the original error", async () => {
  const response = await fetch(
    `${fixture.base}/__resux/image?src=%2Fimg%2Fmissing.png&w=64&fallback=${encodeURIComponent("https://example.com/x.png")}`,
  );
  expect(response.status).toBe(404);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(await response.json()).toEqual({ error: "Image source request failed with status 404." });
});

it("keeps the JSON error when no fallback is configured", async () => {
  const response = await fetch(`${fixture.base}/__resux/image?src=%2Fimg%2Fmissing.png&w=64`);
  expect(response.status).toBe(404);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(await response.json()).toEqual({ error: "Image source request failed with status 404." });
});

// The fallback covers a failure of the source or the transform. It never covers a request that is itself malformed:
// serving the fallback for a bad parameter would hide the mistake that honour-or-refuse exists to surface.
it("refuses an invalid parameter instead of serving the fallback", async () => {
  for (const query of ["w=abc", "w=99999", "q=0", "fit=coverr"]) {
    const response = await fetch(
      `${fixture.base}/__resux/image?src=%2Fimg%2Fmissing.png&${query}&fallback=%2Fimg%2Ffallback.png`,
    );
    expect(response.status, query).toBe(400);
    expect(response.headers.get("content-type"), query).toContain("application/json");
    expect(response.headers.get("x-resux-image-fallback"), query).toBeNull();
  }
});

it("serves the fallback for a source failure when the request is valid", async () => {
  const response = await fetch(
    `${fixture.base}/__resux/image?src=%2Fimg%2Fmissing.png&w=64&fallback=%2Fimg%2Ffallback.png`,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("x-resux-image-fallback")).toBe("1");
});

it("does not use the fallback when the source succeeds", async () => {
  const response = await fetch(
    `${fixture.base}/__resux/image?src=%2Fimg%2Fsource.png&w=64&fallback=%2Fimg%2Ffallback.png`,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("x-resux-image-fallback")).toBeNull();
});
