import { afterAll, beforeAll, expect, it } from "vitest";
import { PNG_1X1, startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

/**
 * A `cache` value the caller supplies explicitly is honoured on every media path. `false`, `0` and `off` mean do not
 * cache; a positive number or a duration sets the max-age; absent keeps the path default. Before this rule the
 * on-the-fly transform paths ignored the parameter and always answered one year immutable.
 */
let fixture: MediaEndpointFixture;

beforeAll(async () => {
  fixture = await startMediaEndpointFixture("media-cache", {
    "public/img/source.png": PNG_1X1,
  });
});

afterAll(async () => {
  await fixture.close();
});

const imageUrl = (cache?: string): string =>
  `${fixture.base}/__resux/image?src=%2Fimg%2Fsource.png&w=64${cache === undefined ? "" : `&c=${encodeURIComponent(cache)}`}`;

const expected: Array<[string, string]> = [
  ["false", "no-store"],
  ["0", "no-store"],
  ["off", "no-store"],
  ["3600", "public, max-age=3600"],
  ["7d", "public, max-age=604800"],
  ["12h", "public, max-age=43200"],
];

for (const [value, header] of expected) {
  it(`honours c=${value} on the image transform path`, async () => {
    const response = await fetch(imageUrl(value));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(header);
  });
}

it("keeps the one-year immutable default when c is absent", async () => {
  const response = await fetch(imageUrl());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
});
