import { describe, expect, it } from "vitest";
import {
  createSignedHalalRuntimeDecision,
  findReviewedRuntimeDecision,
  prepareRuntimeContent,
  serializeRuntimeContent,
  serializeRuntimeContentCanonical,
  verifySignedHalalRuntimeDecision
} from "../src/halal-core/index.js";

// The halal reference documents the runtime-content contract: a 20,000-character default limit, canonical text that is
// bounded in depth and records what it could not read instead of pretending it read it, and signed reviews that are
// specific to one piece of content. None of it had a test, so any of it could have changed silently.

const SECRET = "0123456789abcdef0123456789abcdef";
const page = { kind: "dynamic_page" as const, route: "/x", text: "hello" };

describe("runtime content serialization", () => {
  it("defaults the scan limit to the documented 20,000 characters", () => {
    const prepared = prepareRuntimeContent(page);
    expect(prepared.maxCharacters).toBe(20000);
    expect(prepared.truncated).toBe(false);
  });

  it("truncates content past the limit and says so", () => {
    const prepared = prepareRuntimeContent({ kind: "dynamic_page", text: "a".repeat(25000) });
    expect(prepared.truncated).toBe(true);
    expect(prepared.aiText.length).toBe(20000);
    expect(prepared.localText.length).toBe(20000);
  });

  it("records max_depth for content nested past the bound instead of claiming to have read it", () => {
    let deep: Record<string, unknown> = { value: 1 };
    for (let depth = 0; depth < 200; depth += 1) deep = { child: deep };
    const prepared = prepareRuntimeContent({ kind: "dynamic_page", payload: deep });
    expect(prepared.inspectionIssues).toContain("max_depth");
  });

  it("marks a circular reference in the canonical text rather than dropping it", () => {
    const circular: Record<string, unknown> = { kind: "dynamic_page", payload: {} };
    (circular.payload as Record<string, unknown>).self = circular.payload;
    expect(serializeRuntimeContentCanonical(circular as never)).toContain("circular-reference");
  });

  it("serializes the same content identically whatever order its keys were written in", () => {
    const first = serializeRuntimeContentCanonical({ kind: "dynamic_page", route: "/x", text: "hello" });
    const second = serializeRuntimeContentCanonical({ text: "hello", route: "/x", kind: "dynamic_page" });
    expect(second).toBe(first);
    expect(serializeRuntimeContent({ text: "hello", route: "/x", kind: "dynamic_page" })).toBe(first);
  });
});

describe("signed runtime reviews", () => {
  it("verifies with its own secret and refuses another secret or a tampered decision", () => {
    const signed = createSignedHalalRuntimeDecision(page, { status: "allowed", reason: "ok", reviewerId: "r1" }, SECRET);
    expect(verifySignedHalalRuntimeDecision(signed, SECRET)).toBe(true);
    expect(verifySignedHalalRuntimeDecision(signed, "ffffffffffffffffffffffffffffffff")).toBe(false);
    expect(verifySignedHalalRuntimeDecision({ ...signed, status: "blocked" }, SECRET)).toBe(false);
  });

  it("matches only the content it was signed for", () => {
    const signed = createSignedHalalRuntimeDecision(page, { status: "allowed", reason: "ok", reviewerId: "r1" }, SECRET);
    expect(findReviewedRuntimeDecision(page, [signed], SECRET)).toBeTruthy();
    expect(findReviewedRuntimeDecision({ kind: "dynamic_page", route: "/y", text: "other" }, [signed], SECRET)).toBeUndefined();
    expect(findReviewedRuntimeDecision(page, [signed], "ffffffffffffffffffffffffffffffff")).toBeUndefined();
  });

  it("refuses a review whose expiry is not in the future", () => {
    expect(() =>
      createSignedHalalRuntimeDecision(
        page,
        { status: "allowed", reason: "ok", reviewerId: "r1", expiresAt: "2020-01-01T00:00:00.000Z" },
        SECRET,
      ),
    ).toThrow("later than the review creation time");
  });
});
