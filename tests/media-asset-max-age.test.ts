import { afterAll, beforeAll, expect, it } from "vitest";
import { PNG_1X1, startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

/**
 * The performance module's assetMaxAge is the one value a build sets for every media response. The media handler still
 * decides the header, because only it knows whether a transform happened, but a configured value wins over the per-case
 * defaults, and an explicit per-request cache parameter still wins over the configured value.
 */
const files = { "public/img/source.png": PNG_1X1 };

let configured: MediaEndpointFixture;
let unset: MediaEndpointFixture;
let noModule: MediaEndpointFixture;

beforeAll(async () => {
  configured = await startMediaEndpointFixture("media-asset-max-age", {
    ...files,
    "resux.config.ts": `export default { modules: [["resux:performance", { assetMaxAge: 60 }]] };`,
  });
  unset = await startMediaEndpointFixture("media-asset-max-age-unset", {
    ...files,
    "resux.config.ts": `export default { modules: [["resux:performance", {}]] };`,
  });
  noModule = await startMediaEndpointFixture("media-asset-max-age-none", files);
}, 180_000);

afterAll(async () => {
  await configured.close();
  await unset.close();
  await noModule.close();
});

async function cacheControl(base: string, path: string): Promise<string | null> {
  const response = await fetch(`${base}${path}`);
  expect(response.status).toBe(200);
  return response.headers.get("cache-control");
}

const transformed = "/__resux/image?src=%2Fimg%2Fsource.png&w=64";
const passthrough = "/__resux/image?src=%2Fimg%2Fsource.png";
const video = "/__resux/video?src=%2Fimg%2Fsource.png";

it("applies a configured assetMaxAge to a transformed image", async () => {
  expect(await cacheControl(configured.base, transformed)).toBe("public, max-age=60, immutable");
});

it("applies a configured assetMaxAge to a passthrough image", async () => {
  expect(await cacheControl(configured.base, passthrough)).toBe("public, max-age=60, immutable");
});

it("applies a configured assetMaxAge to video", async () => {
  expect(await cacheControl(configured.base, video)).toBe("public, max-age=60, immutable");
});

it("lets an explicit per-request cache value win over the configured one", async () => {
  expect(await cacheControl(configured.base, `${transformed}&c=1h`)).toBe("public, max-age=3600");
});

it("keeps the per-case defaults when the module is present but assetMaxAge is not set", async () => {
  expect(await cacheControl(unset.base, transformed)).toBe("public, max-age=31536000, immutable");
  expect(await cacheControl(unset.base, passthrough)).toBe("public, max-age=86400");
  expect(await cacheControl(unset.base, video)).toBe("public, max-age=86400");
});

it("keeps the per-case defaults when there is no performance module at all", async () => {
  expect(await cacheControl(noModule.base, transformed)).toBe("public, max-age=31536000, immutable");
  expect(await cacheControl(noModule.base, passthrough)).toBe("public, max-age=86400");
  expect(await cacheControl(noModule.base, video)).toBe("public, max-age=86400");
});
