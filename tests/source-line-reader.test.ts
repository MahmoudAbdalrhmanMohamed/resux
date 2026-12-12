import { describe, expect, it } from "vitest";
import { sourceBlock, sourceLines } from "./helpers/source-text.js";

// A test that reads a file by line is making a platform claim. A Windows checkout writes CRLF, so a split on "\n" leaves
// a carriage return on every line and an anchored pattern misses; `indexOf("\n}")` returns -1 and the slice that follows
// runs to the end of the file, which a set comparison can still pass on. These cases pin the reader and the block reader
// on both line endings, and pin that a block is the block rather than a superset of it.
const LF = [
  "export interface Thing {",
  "  first: Ref<number>",
  "  second: Ref<string>",
  "}",
  "",
  "export interface Other {",
  "  third: Ref<boolean>",
  "}",
].join("\n");
const CRLF = LF.replace(/\n/g, "\r\n");

describe("sourceLines", () => {
  it("reads the same lines from a LF and a CRLF file", () => {
    expect(sourceLines(CRLF)).toEqual(sourceLines(LF));
  });

  it("leaves no carriage return for an anchored pattern to trip on", () => {
    expect(sourceLines(CRLF).every((line) => !line.includes("\r"))).toBe(true);
    expect(sourceLines(CRLF)[0]).toBe("export interface Thing {");
  });
});

describe("sourceBlock", () => {
  it("returns the block, not the rest of the file", () => {
    const block = sourceBlock(LF, "export interface Thing {");
    expect(block.lines).toEqual(["  first: Ref<number>", "  second: Ref<string>"]);
    // The exactness that the old slice lost: the block stops at its own closing brace.
    expect(block.lines.join("\n")).not.toContain("Other");
    expect(block.lines.length).toBeLessThan(sourceLines(LF).length);
  });

  it("returns the same block from a CRLF file", () => {
    const block = sourceBlock(CRLF, "export interface Thing {");
    expect(block.lines).toEqual(["  first: Ref<number>", "  second: Ref<string>"]);
    expect(block.nextLine).toBe(4);
  });

  it("throws instead of returning an empty or oversized slice", () => {
    expect(() => sourceBlock(LF, "export interface Missing {")).toThrow(/No line starts with/);
    expect(() => sourceBlock("export interface Unclosed {\n  a: number\n", "export interface Unclosed {")).toThrow(/no closing brace/);
  });
});
