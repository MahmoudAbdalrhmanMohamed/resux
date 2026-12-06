import { afterAll, beforeAll, expect, it } from "vitest";
import { PNG_1X1, startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

let fixture: MediaEndpointFixture;

beforeAll(async () => {
  fixture = await startMediaEndpointFixture("image-format", { "public/img/source.png": PNG_1X1 });
});

afterAll(async () => {
  await fixture.close();
});

const transform = (query: string) =>
  fetch(`${fixture.base}/__resux/image?src=%2Fimg%2Fsource.png&w=32${query}`);

it("produces every format it says it supports", async () => {
  for (const [requested, expected] of [
    ["webp", "image/webp"],
    ["avif", "image/avif"],
    ["png", "image/png"],
    ["jpeg", "image/jpeg"],
    ["jpg", "image/jpeg"],
    ["gif", "image/gif"],
  ]) {
    const response = await transform(`&f=${requested}`);
    expect(response.status, `f=${requested}`).toBe(200);
    expect(response.headers.get("content-type"), `f=${requested}`).toBe(expected);
  }
});

it("refuses a format it cannot produce instead of serving different bytes", async () => {
  for (const requested of ["tiff", "bmp", "BOGUS"]) {
    const response = await transform(`&f=${requested}`);
    expect(response.status, `f=${requested}`).toBe(400);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain(`"${requested}"`);
    expect(body.error).toContain("webp, avif, png, jpeg, gif");
  }
});

it("keeps negotiation without an explicit format exactly as it was", async () => {
  const response = await transform("");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
});
