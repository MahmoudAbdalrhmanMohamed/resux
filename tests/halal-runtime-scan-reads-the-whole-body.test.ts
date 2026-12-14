import os from "node:os";
import { describe, expect, it } from "vitest";
import { createHalalResponseScanner } from "../src/halal-core/runtime/responseScan.js";

// A body under the limit is scanned in full, not up to the first `limit` characters of its serialization. The
// serialization carries the kind, route, id and title as well as the body, so a budget equal to the limit stops inside
// the body: a 450-character body at a 500-character limit lost its last characters, and the word that sat in them was
// never read. Both cases below are the same word in the same-sized body, one at the head and one at the tail, so the
// assertion is about the whole body being read rather than about where the word happens to sit.
const LIMIT = 500;
const BODY = 450;
const WORD = ["c", "a", "s", "i", "n", "o"].join("");

function scanner() {
  return createHalalResponseScanner({ appRoot: os.tmpdir(), policy: { halalAI: { runtimeScanMaxCharacters: LIMIT } } });
}

function bodyWithWordAt(position: "head" | "tail"): string {
  const filler = "x".repeat(BODY - WORD.length - 1);
  return position === "head" ? `${WORD} ${filler}` : `${filler} ${WORD}`;
}

describe("the runtime scan reads the whole body, not the start of its serialization", () => {
  it("refuses a body just under the limit when the blocked word is at the tail", async () => {
    const body = bodyWithWordAt("tail");
    expect(body.length).toBe(BODY);

    const verdict = await scanner().scanResponse({ kind: "text", route: "/api/tail", body });

    expect(verdict.outcome).toBe("refuse");
    expect(verdict.refusal?.reason).toBe("content");
  });

  it("refuses the same body when the blocked word is at the head", async () => {
    const body = bodyWithWordAt("head");
    expect(body.length).toBe(BODY);

    const verdict = await scanner().scanResponse({ kind: "text", route: "/api/head", body });

    expect(verdict.outcome).toBe("refuse");
    expect(verdict.refusal?.reason).toBe("content");
  });

  it("still serves the same body when it holds no blocked word", async () => {
    const verdict = await scanner().scanResponse({ kind: "text", route: "/api/clean", body: "x".repeat(BODY) });

    expect(verdict.outcome).toBe("allow");
  });
});
