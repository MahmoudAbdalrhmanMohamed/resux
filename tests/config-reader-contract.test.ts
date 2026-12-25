import { describe, expect, it } from "vitest";
import { readOneOf, resolveResuxConfig } from "../src/core/config.ts";

// The reader's contract, because the next field with a fixed set will inherit it. Absent means absent - `undefined` and
// `null`, which a JS config writes for "unset" - and takes the default. Everything else is a decision the project made,
// and a decision the build cannot act on stops it: an empty string is not "unset", and a number is not a near miss.

const messageOf = (run: () => unknown) => {
  try {
    run();
    return "";
  } catch (error) {
    return (error as Error).message;
  }
};

describe("readOneOf", () => {
  it("takes the default only when the value is absent", () => {
    expect(readOneOf(undefined, ["a", "b"] as const, "field", "a")).toBe("a");
    expect(readOneOf(null, ["a", "b"] as const, "field", "a")).toBe("a");
    expect(readOneOf("b", ["a", "b"] as const, "field", "a")).toBe("b");
  });

  it("refuses an empty string, a number and an unknown string, naming the field, the value and the set", () => {
    expect(messageOf(() => readOneOf("", ["a", "b"] as const, "field", "a"))).toContain('Unsupported field "". Resux supports "a", "b".');
    expect(messageOf(() => readOneOf(123, ["a", "b"] as const, "field", "a"))).toContain("Unsupported field 123. Resux supports");
    expect(messageOf(() => readOneOf("c", ["a", "b"] as const, "field", "a"))).toContain('Unsupported field "c". Resux supports');
  });
});

describe("builder and serverBuilder under the reader", () => {
  it("takes the default when the field is absent", () => {
    const resolved = resolveResuxConfig({});
    expect(resolved.builder).toBe("vite");
    expect(resolved.serverBuilder).toBe("nitro");
  });

  it("refuses an empty or non-string builder, instead of choosing one for the project", () => {
    expect(messageOf(() => resolveResuxConfig({ builder: "" }))).toContain('Unsupported builder "". Resux supports "vite".');
    expect(messageOf(() => resolveResuxConfig({ builder: 123 }))).toContain("Unsupported builder 123. Resux supports");
    expect(messageOf(() => resolveResuxConfig({ serverBuilder: "" }))).toContain('Unsupported serverBuilder "". Resux supports "nitro".');
  });

  it("accepts the one builder that exists", () => {
    expect(resolveResuxConfig({ builder: "vite", serverBuilder: "nitro" }).builder).toBe("vite");
  });
});
