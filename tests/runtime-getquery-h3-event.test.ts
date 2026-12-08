import { describe, expect, it } from "vitest";
import { getQuery } from "resuxjs/runtime";

function h3Event(url: string) {
  const parsed = new URL(url, "http://localhost");
  return { path: parsed.pathname, node: { req: { url }, res: {} }, context: {} } as never;
}

describe("getQuery on an h3 event that did not come from the Resux server", () => {
  it("parses the query string when the event carries no parsed query", () => {
    expect(getQuery(h3Event("/api/products?q=a&tag=x&tag=y"))).toEqual({ q: "a", tag: ["x", "y"] });
  });

  it("prefers the parsed query the Resux server attaches", () => {
    const event = { path: "/api/x", node: { req: { url: "/api/x?a=1" }, res: {} }, query: { a: "1", b: "2" } } as never;
    expect(getQuery(event)).toEqual({ a: "1", b: "2" });
  });
});
