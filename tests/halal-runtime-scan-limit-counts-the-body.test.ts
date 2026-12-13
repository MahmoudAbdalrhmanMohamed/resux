import os from "node:os";
import { describe, expect, it } from "vitest";
import { createHalalResponseScanner } from "../src/halal-core/runtime/responseScan.js";
import { formatHalalRefusal } from "../src/halal-core/runtime/refusal.js";

// halalAI.runtimeScanMaxCharacters is documented as the size of a response the scan will inspect, and a body is the only
// part of a response a project can measure. The scan serializes the body together with the kind, route, id and title it
// carries - fixed overhead of about 180 characters nobody can see or control - and that overhead used to be charged to
// the limit: a 200-character limit refused a 21-character body and said "body 21 characters, over the 200-character
// limit", two numbers contradicting each other in one sentence. The limit now counts the body, the wrapper is still
// scanned in full, and the message reports the number it measured.
const LIMIT = 200;

function scanner(limit = LIMIT) {
  return createHalalResponseScanner({ appRoot: os.tmpdir(), policy: { halalAI: { runtimeScanMaxCharacters: limit } } });
}

describe("the runtime scan limit counts the response body", () => {
  it("serves a body far below the limit", async () => {
    const verdict = await scanner().scanResponse({ kind: "json", route: "/api/under", body: '{"text":"xxxxxxxxxx"}' });

    expect(verdict.outcome).toBe("allow");
    expect(verdict.refusal).toBeUndefined();
  });

  it("serves a body exactly at the limit and refuses one character more", async () => {
    const atLimit = await scanner().scanResponse({ kind: "text", route: "/api/at", body: "y".repeat(LIMIT) });
    expect(atLimit.outcome).toBe("allow");

    const over = await scanner().scanResponse({ kind: "text", route: "/api/over", body: "y".repeat(LIMIT + 1) });
    expect(over.outcome).toBe("refuse");
    // The number in the refusal is the body's, in the units the project set, and the limit beside it is the project's.
    expect(over.refusal).toEqual({ reason: "content_too_large", limit: LIMIT, characters: LIMIT + 1 });
    const message = JSON.parse(formatHalalRefusal("json", over.refusal).body) as { message: string };
    expect(message.message).toContain(`${LIMIT + 1} characters`);
    expect(message.message).toContain(`${LIMIT}-character limit`);
  });

  it("still scans the wrapper around a small body, so the limit is not a way past the route", async () => {
    // A body well under the limit, a route the rules match: the route is part of the serialization and has to be read.
    // If the wrapper were skipped whenever the body was under the limit, a small body would be a way to serve a route
    // nothing inspected.
    const verdict = await scanner().scanResponse({ kind: "json", route: "/casino-deals", body: '{"a":1}' });

    expect(verdict.outcome).toBe("refuse");
    expect(verdict.refusal?.reason).toBe("content");
    expect(verdict.decision?.categories).toContain("haram_business");
  });
});
