import { describe, expect, it } from "vitest";
import { withVariants } from "../src/halal-core/rules/scanVariants.js";
import { blankGeneratedRuns } from "../src/halal-core/scanner/neutralizeBlobs.js";

const checkCafe = withVariants((text: string) => (text.includes("cafe") ? ["cafe"] : []));

describe("halal variants ignore machine-generated runs", () => {
  it("blanks a hex run and keeps the text length", () => {
    const hash = "0123456789abcdefc4f30123456789abcdef0123456789";
    const blanked = blankGeneratedRuns(`prefix ${hash} suffix`);
    expect(blanked).toContain("prefix ");
    expect(blanked).toContain(" suffix");
    expect(blanked.length).toBe(`prefix ${hash} suffix`.length);
    expect(blanked).not.toContain("c4f3");
  });

  it("does not let a hash manufacture a keyword through the leetspeak variant", () => {
    // "c4f3" inside a long hex run reads as "cafe" once leetspeak is undone; that is not written text.
    const text = "const digest = '0123456789abcdefc4f30123456789abcdef0123456789'";
    expect(checkCafe(text)).toEqual([]);
  });

  it("scans past the 2,000,000-character cap the variants used to apply", () => {
    // Padding a file with harmless bytes must not push a written keyword out of reach.
    const text = `${"x".repeat(2_000_000)} cafe`;
    expect(checkCafe(text)).toEqual(["cafe"]);
  });

  it("still finds the keyword in written text, including through normalization", () => {
    expect(checkCafe("our cafe menu")).toEqual(["cafe"]);
    expect(checkCafe("c a f e")).toEqual(["cafe"]);
    expect(checkCafe("c4f3")).toEqual(["cafe"]);
  });
  it("keeps each text's variants to itself across calls", () => {
    // The variant cache holds one entry. A stale hit would let one text's variants answer for another, so the
    // hash-only text, which must not read as a keyword, is checked either side of a written one.
    const hashOnly = "const digest = '0123456789abcdefc4f30123456789abcdef0123456789'";
    expect(checkCafe(hashOnly)).toEqual([]);
    expect(checkCafe("c a f e")).toEqual(["cafe"]);
    expect(checkCafe(hashOnly)).toEqual([]);
  });

  it("finds a keyword past the old cap inside a long text", () => {
    const text = `${"x".repeat(2_100_000)} our cafe menu`;
    expect(checkCafe(text)).toEqual(["cafe"]);
  });
});
