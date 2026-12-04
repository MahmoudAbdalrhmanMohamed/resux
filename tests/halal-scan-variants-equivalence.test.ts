import { describe, expect, it } from "vitest";
import { mapConfusables, undoLeetspeak } from "../src/halal-core/rules/scanVariants.js";

// The scan-speed change must not change what any variant looks like: a different variant could hide a match.
// These are the previous implementations, kept as the reference the faster ones are compared against.
const CONFUSABLES: Record<string, string> = {
  "\u0430": "a", "\u0435": "e", "\u043E": "o", "\u0440": "p", "\u0441": "c",
  "\u0445": "x", "\u0443": "y", "\u0456": "i", "\u0458": "j", "\u0455": "s",
  "\u04CF": "l", "\u0501": "d", "\u051B": "q", "\u051D": "w", "\u0432": "b",
  "\u043D": "h", "\u043A": "k", "\u043C": "m", "\u0442": "t", "\u0437": "3",
  "\u03B1": "a", "\u03BF": "o", "\u03B5": "e", "\u03B9": "i", "\u03BD": "v",
  "\u03C1": "p", "\u03C4": "t", "\u03BA": "k", "\u03C5": "u", "\u03C7": "x",
  "\u03B2": "b", "\u03B7": "n", "\u03BC": "u", "\u03C9": "w",
};
const LEET: Record<string, string> = {
  "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b",
  "@": "a", "$": "s", "!": "i", "|": "l",
};
function referenceMapConfusables(text: string): string {
  let out = "";
  for (const char of text) out += CONFUSABLES[char] ?? char;
  return out;
}
function referenceUndoLeetspeak(text: string): string {
  return text.replace(/[A-Za-z0-9@$!|]{3,}/g, (token) => {
    if (!/[A-Za-z]/.test(token) || !/[0-9@$!|]/.test(token)) return token;
    return token.replace(/[0-9@$!|]/g, (char) => LEET[char] ?? char);
  });
}

// Small deterministic generator so a failure reproduces.
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALPHABET = [
  ..."abcXYZ019 ",
  ..."@$!|<>&;=\"'-_.\n\t",
  ...Object.keys(CONFUSABLES),
  "\u00e9", "\u0301", "\u200b", "\u{1F600}", "\u0640", "\ud83d",
];

function randomText(next: () => number, maxLength: number): string {
  const length = Math.floor(next() * maxLength);
  let out = "";
  for (let i = 0; i < length; i += 1) out += ALPHABET[Math.floor(next() * ALPHABET.length)];
  return out;
}

describe("scan variants stay identical to the reference implementations", () => {
  it("mapConfusables matches the reference on 20000 random texts", () => {
    const next = rng(1);
    for (let i = 0; i < 20000; i += 1) {
      const text = randomText(next, 40);
      expect(mapConfusables(text)).toBe(referenceMapConfusables(text));
    }
  });

  it("undoLeetspeak matches the reference on 20000 random texts", () => {
    const next = rng(2);
    for (let i = 0; i < 20000; i += 1) {
      const text = randomText(next, 40);
      expect(undoLeetspeak(text)).toBe(referenceUndoLeetspeak(text));
    }
  });

  it("matches on the edge cases: runs of 1, 2 and 3 characters, symbols only, digits only, run borders", () => {
    const cases = ["", "a", "a1", "a1b", "123", "1234", "@@@", "a@", "@@a", "ab c1d e2 f33 ggg", "1a1 a1a 11a",
      "x|x", "$$$ $a$ 5", "a1\u0301b2", "\u0430\u0441", "c4s1n0", "(a1b)", "a1b-2c3", "ab12\n34cd"];
    for (const text of cases) {
      expect(undoLeetspeak(text)).toBe(referenceUndoLeetspeak(text));
      expect(mapConfusables(text)).toBe(referenceMapConfusables(text));
    }
  });

  it("stays linear on one very long run of token characters", () => {
    const text = "a".repeat(400_000) + "1" + "b".repeat(400_000);
    const started = Date.now();
    const out = undoLeetspeak(text);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(out).toBe(referenceUndoLeetspeak(text));
  });
});

describe("email redaction stays identical to the pattern it replaced", () => {
  const REFERENCE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  it("matches the pattern on 40000 random texts", async () => {
    const { redactEmails } = await import("../src/halal-core/ai/redactSensitiveData.js");
    const alphabet = [..."ab1Z._%+-@@ @ c", "o", "m", "\n", "\u00e9"];
    const next = rng(3);
    for (let i = 0; i < 40000; i += 1) {
      const length = Math.floor(next() * 30);
      let text = "";
      for (let j = 0; j < length; j += 1) text += alphabet[Math.floor(next() * alphabet.length)];
      expect(redactEmails(text, "[E]")).toBe(text.replace(REFERENCE, "[E]"));
    }
  });
  it("covers adjacent addresses and failed first domains", async () => {
    const { redactEmails } = await import("../src/halal-core/ai/redactSensitiveData.js");
    for (const text of ["a@b.cc+d@e.ff", "a@b.c@d.ee", "a@b.ccd@e.ff", "@a.bb", "a@.bb", "a@b", "x@y.zz.", "a@@b.cc", "a@b.cc@d.ee",
      "name@example.com and other@mail.org.", "-@a.bb", "..@a.bb"]) {
      expect(redactEmails(text, "[E]")).toBe(text.replace(REFERENCE, "[E]"));
    }
  });
  it("is linear on a long run of letters", async () => {
    const { redactEmails } = await import("../src/halal-core/ai/redactSensitiveData.js");
    const text = "a".repeat(500_000);
    const started = Date.now();
    expect(redactEmails(text, "[E]")).toBe(text);
    expect(Date.now() - started).toBeLessThan(500);
    const many = "a".repeat(100_000) + "@" + "b".repeat(100_000);
    const startedMany = Date.now();
    expect(redactEmails(many, "[E]")).toBe(many);
    expect(Date.now() - startedMany).toBeLessThan(500);
  });
});

describe("response scan limit", () => {
  it("scans a clean body of 400,000 characters and still refuses one over the 500,000 default", async () => {
    const { createHalalResponseScanner } = await import("../src/halal-core/runtime/responseScan.js");
    const scanner = createHalalResponseScanner({ appRoot: "/nonexistent", policy: {}, enabled: true, logger: () => {} });
    const clean = "<p>hello world</p>".repeat(Math.ceil(400_000 / 18)).slice(0, 400_000);
    expect((await scanner.scanResponse({ kind: "html", route: "/a", body: clean })).outcome).toBe("allow");
    const over = "<p>hello world</p>".repeat(Math.ceil(520_000 / 18)).slice(0, 520_000);
    expect((await scanner.scanResponse({ kind: "html", route: "/b", body: over })).outcome).toBe("refuse");
  }, 30_000);

  it("a keyword in the last part of a long body is still found", async () => {
    const { createHalalResponseScanner } = await import("../src/halal-core/runtime/responseScan.js");
    const scanner = createHalalResponseScanner({ appRoot: "/nonexistent", policy: {}, enabled: true, logger: () => {} });
    const body = "<p>hello world</p>".repeat(Math.ceil(300_000 / 18)).slice(0, 300_000) + "<p>online casino bonus</p>";
    expect((await scanner.scanResponse({ kind: "html", route: "/c", body })).outcome).toBe("refuse");
  }, 30_000);

  it("one long run of letters is scanned in well under a second", async () => {
    const { createHalalResponseScanner } = await import("../src/halal-core/runtime/responseScan.js");
    const scanner = createHalalResponseScanner({ appRoot: "/nonexistent", policy: {}, enabled: true, logger: () => {} });
    const started = Date.now();
    await scanner.scanResponse({ kind: "html", route: "/d", body: "a".repeat(250_000) });
    expect(Date.now() - started).toBeLessThan(2000);
  }, 30_000);
});
