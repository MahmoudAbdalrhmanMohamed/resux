import { afterAll, beforeAll, expect, it } from "vitest";
import { PNG_1X1, startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

let fixture: MediaEndpointFixture;

beforeAll(async () => {
  fixture = await startMediaEndpointFixture("media-honour-or-refuse", {
    "public/img/source.png": PNG_1X1,
  });
});

afterAll(async () => {
  await fixture.close();
});

const image = (query: string) =>
  fetch(`${fixture.base}/__resux/image?src=%2Fimg%2Fsource.png${query}`);
const video = (query: string) =>
  fetch(`${fixture.base}/__resux/video?src=%2Fimg%2Fsource.png${query}`);

async function refusal(response: Response): Promise<string> {
  expect(response.status).toBe(400);
  expect(response.headers.get("content-type")).toContain("application/json");
  // A refusal must never be cached: a shared cache that keeps a bad answer would keep serving it after the URL is fixed.
  expect(response.headers.get("cache-control")).toBe("no-store");
  return ((await response.json()) as { error: string }).error;
}

it("honours an explicit width exactly", async () => {
  const response = await image("&w=64");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
});

it("refuses a width that is not a number", async () => {
  expect(await refusal(await image("&w=abc"))).toBe('Image width "abc" is not a number.');
});

it("refuses a width above the accepted range instead of clamping it", async () => {
  expect(await refusal(await image("&w=99999"))).toBe("Image width 99999 is out of range (1-8192).");
});

it("refuses a height that is not a number", async () => {
  expect(await refusal(await image("&h=abc"))).toBe('Image height "abc" is not a number.');
});

it("refuses a quality outside the accepted range instead of clamping it", async () => {
  expect(await refusal(await image("&q=150"))).toBe("Image quality 150 is out of range (1-100).");
});

it("refuses an unknown fit instead of defaulting to inside", async () => {
  expect(await refusal(await image("&fit=coverr"))).toBe(
    'Unsupported fit "coverr". Available fits: cover, contain, fill, inside, outside.',
  );
});

it("refuses an unknown video format instead of serving mp4", async () => {
  expect(await refusal(await video("&f=avi"))).toBe(
    'Unsupported video format "avi". Available formats: mp4, webm.',
  );
});

it("refuses a video quality outside the accepted range instead of clamping it", async () => {
  expect(await refusal(await video("&q=100"))).toBe("Video quality 100 is out of range (144-4320).");
});

it("refuses a cache value it cannot read", async () => {
  expect(await refusal(await image("&cache=maybe"))).toBe(
    'Unsupported cache value "maybe". Use seconds (e.g. 86400), a duration (1h, 2d), or true/false.',
  );
});

it("refuses two different values for the same parameter", async () => {
  expect(await refusal(await image("&f=png&format=webp"))).toBe(
    'Conflicting values for "f" ("png") and "format" ("webp"). Provide only one.',
  );
});

it("accepts the same value under both names", async () => {
  const response = await image("&f=png&format=png");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
});

it("refuses a misspelled reserved key instead of ignoring it", async () => {
  expect(await refusal(await image("&qulity=80"))).toBe(
    'Unknown image parameter "qulity". Did you mean "quality"?',
  );
});

it("keeps a genuine pass-through modifier working", async () => {
  const response = await image("&blur=5");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
});
