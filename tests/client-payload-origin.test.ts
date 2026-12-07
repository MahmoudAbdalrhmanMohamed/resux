import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "../src/runtime/index.js";

// The client runs from the built bundle, so these cases load the real concatenated source and execute the
// normalizer out of it, with a stand-in `location`. A payload built on one origin and served from another
// must navigate on the origin the browser is actually on.
function loadNormalizer(origin: string) {
  const source = getClientRuntimeSource();
  const start = source.indexOf("function normalizeClientRouteOrigin");
  const end = source.indexOf("if(!globalThis.__RESUX__&&typeof document");
  expect(start, "the client source carries the origin normalizer").toBeGreaterThan(-1);
  expect(end, "the normalizer sits before the payload bootstrap").toBeGreaterThan(start);
  const snippet = source.slice(start, end);
  const factory = new Function("location", `${snippet}; return normalizeClientPayloadOrigin;`);
  return factory({ origin }) as (payload: unknown) => any;
}

describe("client payload route origin", () => {
  it("rewrites a route built on another origin to the origin the page runs on", () => {
    const normalize = loadNormalizer("https://preview.example.com");
    const payload = { route: { path: "/about", origin: "https://build.example.com" } };
    expect(normalize(payload).route.origin).toBe("https://preview.example.com");
  });

  it("leaves a route already on this origin alone", () => {
    const normalize = loadNormalizer("https://build.example.com");
    const route = { path: "/about", origin: "https://build.example.com" };
    expect(normalize({ route }).route).toBe(route);
  });

  it("rewrites the nested route a payload response carries", () => {
    const normalize = loadNormalizer("https://preview.example.com");
    const payload = { payload: { route: { path: "/about", origin: "https://build.example.com" } } };
    expect(normalize(payload).payload.route.origin).toBe("https://preview.example.com");
  });

  it("passes a payload that is not an object straight through", () => {
    const normalize = loadNormalizer("https://preview.example.com");
    expect(normalize(null)).toBeNull();
    expect(normalize("text")).toBe("text");
  });

  it("applies the normalizer to a fetched route payload, not only to the bootstrap payload", () => {
    const source = getClientRuntimeSource();
    expect(source).toContain("return normalizeClientPayloadOrigin(await response.json());");
  });
});
