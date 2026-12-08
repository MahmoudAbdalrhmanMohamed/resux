import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

const BRAND_WOFF2 = Buffer.from("d09GMgABAAAAAAAgAA0AAAAA", "base64");

let googleFixture: MediaEndpointFixture;
let localFixture: MediaEndpointFixture;
let googleWarnings: string[] = [];
let localWarnings: string[] = [];

function messagesOf(spy: ReturnType<typeof vi.spyOn>): string[] {
  return spy.mock.calls.map((call) => call.map((part) => String(part)).join(" "));
}

beforeAll(async () => {
  const googleSpy = vi.spyOn(console, "warn");
  googleFixture = await startMediaEndpointFixture("fonts-google-warning", {
    "resux.config.ts": `export default { modules: [["resuxjs/fonts", { families: [
      { name: "Inter", weights: ["regular"] },
      { name: "Roboto", weights: ["regular"] }
    ] }]] };`,
  });
  googleWarnings = messagesOf(googleSpy);
  googleSpy.mockRestore();

  const localSpy = vi.spyOn(console, "warn");
  localFixture = await startMediaEndpointFixture("fonts-local-warning", {
    "resux.config.ts": `export default { modules: [["resuxjs/fonts", { families: [
      { name: "BrandLocal", provider: "local", src: "/fonts/brand.woff2", weight: "bold" }
    ] }]] };`,
    "public/fonts/brand.woff2": BRAND_WOFF2,
  });
  localWarnings = messagesOf(localSpy);
  localSpy.mockRestore();
});

afterAll(async () => {
  await googleFixture.close();
  await localFixture.close();
});

function selfHostWarnings(warnings: string[]): string[] {
  return warnings.filter((line) => line.includes("self-hosted no font files"));
}

it("names the google families that will be requested from google at runtime", () => {
  const warning = selfHostWarnings(googleWarnings)[0];
  expect(warning).toBeDefined();
  expect(warning).toContain('"Inter"');
  expect(warning).toContain('"Roboto"');
  expect(warning).toContain("fonts.googleapis.com");
});

it("stays quiet for a family that serves its own files", () => {
  expect(selfHostWarnings(localWarnings)).toEqual([]);
});

it("does not fail the build", () => {
  expect(googleFixture.base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
});
