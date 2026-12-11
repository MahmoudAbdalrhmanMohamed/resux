import { describe, expect, it } from "vitest";
import { contentRangeHeader, parseSingleByteRange } from "../src/public-assets/range.js";

const SIZE = 1000;

describe("parseSingleByteRange", () => {
  it("serves the first N bytes", () => {
    expect(parseSingleByteRange("bytes=0-99", SIZE)).toEqual({ kind: "range", start: 0, end: 99 });
  });

  it("serves an open-ended range to the last byte", () => {
    expect(parseSingleByteRange("bytes=500-", SIZE)).toEqual({ kind: "range", start: 500, end: 999 });
  });

  it("clamps an end past the file instead of refusing it", () => {
    expect(parseSingleByteRange("bytes=900-5000", SIZE)).toEqual({ kind: "range", start: 900, end: 999 });
  });

  it("serves the last N bytes for a suffix range", () => {
    expect(parseSingleByteRange("bytes=-100", SIZE)).toEqual({ kind: "range", start: 900, end: 999 });
    expect(parseSingleByteRange("bytes=-5000", SIZE)).toEqual({ kind: "range", start: 0, end: 999 });
  });

  it("reports a start past the file as unsatisfiable", () => {
    expect(parseSingleByteRange("bytes=1000-", SIZE)).toEqual({ kind: "unsatisfiable" });
    expect(parseSingleByteRange("bytes=2000-3000", SIZE)).toEqual({ kind: "unsatisfiable" });
  });

  it("reports a zero-length suffix and an empty file as unsatisfiable", () => {
    expect(parseSingleByteRange("bytes=-0", SIZE)).toEqual({ kind: "unsatisfiable" });
    expect(parseSingleByteRange("bytes=0-0", 0)).toEqual({ kind: "unsatisfiable" });
  });

  it("ignores several ranges rather than answering with the first", () => {
    expect(parseSingleByteRange("bytes=0-99,200-299", SIZE)).toEqual({ kind: "ignore" });
  });

  it("ignores a unit it does not serve", () => {
    expect(parseSingleByteRange("items=0-99", SIZE)).toEqual({ kind: "ignore" });
    expect(parseSingleByteRange("bytes 0-99", SIZE)).toEqual({ kind: "ignore" });
  });

  it("ignores malformed values", () => {
    for (const value of ["bytes=", "bytes=-", "bytes=abc-def", "bytes=0-abc", "bytes=99-0", "bytes=--5"]) {
      expect(parseSingleByteRange(value, SIZE)).toEqual({ kind: "ignore" });
    }
  });

  it("ignores a missing or empty header", () => {
    expect(parseSingleByteRange(null, SIZE)).toEqual({ kind: "ignore" });
    expect(parseSingleByteRange("", SIZE)).toEqual({ kind: "ignore" });
  });

  it("accepts a byte-identical single range at the last byte", () => {
    expect(parseSingleByteRange("bytes=999-999", SIZE)).toEqual({ kind: "range", start: 999, end: 999 });
  });
});

describe("contentRangeHeader", () => {
  it("describes a satisfiable range", () => {
    expect(contentRangeHeader({ kind: "range", start: 0, end: 99 }, SIZE)).toBe("bytes 0-99/1000");
  });

  it("describes the size for a refusal", () => {
    expect(contentRangeHeader({ kind: "unsatisfiable" }, SIZE)).toBe("bytes */1000");
  });

  it("says nothing when the whole file is the answer", () => {
    expect(contentRangeHeader({ kind: "ignore" }, SIZE)).toBeUndefined();
  });
});
