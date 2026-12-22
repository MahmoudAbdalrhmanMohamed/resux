import os from "node:os";
import { describe, expect, it } from "vitest";
import { createHalalResponseScanner } from "../src/halal-core/runtime/responseScan.js";
import { formatHalalRefusal } from "../src/halal-core/runtime/refusal.js";

// A 451 used to say one thing for every refusal: that the response "did not pass the Resux halal compliance check".
// For a body that was never inspected because it was over the scan limit, that accuses content nobody read - an
// ordinary 600 KB list endpoint came back carrying a religious-compliance message. These cases hold the refusal to the
// thing that actually happened, and hold the content refusal to its original words so nothing else moves with it.
const LIMIT = 100;
const LONG_BODY = `<main>${"x".repeat(500)}</main>`;

function scannerWith(policy: Parameters<typeof createHalalResponseScanner>[0]["policy"]) {
  return createHalalResponseScanner({ appRoot: os.tmpdir(), policy });
}

describe("a body over the scan limit", () => {
  it("is refused with the size, the limit and the key that raises it", async () => {
    const scanner = scannerWith({ halalAI: { runtimeScanMaxCharacters: LIMIT } });
    const verdict = await scanner.scanResponse({ kind: "json", route: "/api/products", body: LONG_BODY });

    expect(verdict.outcome).toBe("refuse");
    expect(verdict.refusal).toEqual({
      reason: "content_too_large",
      limit: LIMIT,
      characters: LONG_BODY.length,
    });

    const formatted = formatHalalRefusal("json", verdict.refusal);
    const payload = JSON.parse(formatted.body) as { error: string; message: string };
    expect(payload.error).toBe("content_too_large_to_scan");
    expect(payload.message).toContain(`${LONG_BODY.length} characters`);
    expect(payload.message).toContain(`${LIMIT}-character limit`);
    expect(payload.message).toContain("halalAI.runtimeScanMaxCharacters");
    // The sentence that made a large product list look like haram content is gone from this refusal.
    expect(payload.message).not.toContain("did not pass the Resux halal compliance check");
    expect(payload.message).toContain("was not judged");
  });

  it("says it again when the same body comes back a second time", async () => {
    // The verdict cache is keyed by body hash, so every repeat of an oversized body is a cache hit. The reason has to
    // survive that path, or the second request answers with the message this whole change replaced.
    const scanner = scannerWith({ halalAI: { runtimeScanMaxCharacters: LIMIT } });
    const first = await scanner.scanResponse({ kind: "json", route: "/api/products", body: LONG_BODY });
    const second = await scanner.scanResponse({ kind: "json", route: "/api/products", body: LONG_BODY });

    expect(first.refusal?.reason).toBe("content_too_large");
    expect(second.cached).toBe(true);
    expect(second.refusal).toEqual({ reason: "content_too_large", limit: LIMIT, characters: LONG_BODY.length });
    const payload = JSON.parse(formatHalalRefusal("json", second.refusal).body) as { error: string; message: string };
    expect(payload.error).toBe("content_too_large_to_scan");
    expect(payload.message).not.toContain("did not pass the Resux halal compliance check");
  });

  it("keeps a content refusal a content refusal on the cache hit too", async () => {
    const scanner = scannerWith({});
    const body = '{"offer":"online casino jackpot"}';
    await scanner.scanResponse({ kind: "json", route: "/api/deals", body });
    const second = await scanner.scanResponse({ kind: "json", route: "/api/deals", body });
    expect(second.cached).toBe(true);
    expect(second.refusal?.reason).toBe("content");
  });

  it("says the same thing in an HTML refusal and in plain text", async () => {
    const scanner = scannerWith({ halalAI: { runtimeScanMaxCharacters: LIMIT } });
    const verdict = await scanner.scanResponse({ kind: "html", route: "/", body: LONG_BODY });

    const html = formatHalalRefusal("html", verdict.refusal);
    expect(html.contentType).toContain("text/html");
    expect(html.body).toContain("Content unavailable");
    expect(html.body).toContain(`${LIMIT}-character limit`);
    expect(html.body).not.toContain("did not pass the Resux halal compliance check");

    const text = formatHalalRefusal("text", verdict.refusal);
    expect(text.body).toContain(`${LONG_BODY.length} characters`);
    expect(text.body).not.toContain("did not pass the Resux halal compliance check");
  });

  it("names the content, not the size, when a rule matched as well", async () => {
    // A body can be both over the limit and flagged. Something really was found, so the message names that rather than
    // telling the reader the body was never judged.
    // The flagged word sits in the route, which the scan reads before it stops at the limit, so this body is both
    // flagged and truncated.
    const scanner = scannerWith({ halalAI: { runtimeScanMaxCharacters: LIMIT } });
    const verdict = await scanner.scanResponse({
      kind: "json",
      route: "/casino-deals",
      body: `{"offer":"plain"}${"x".repeat(500)}`,
    });

    expect(verdict.outcome).toBe("refuse");
    expect(verdict.decision?.categories).toContain("runtime_content_truncated");
    expect(verdict.refusal?.reason).toBe("content");
  });
});

describe("a refusal that is not about size", () => {
  it("keeps the original content refusal word for word", async () => {
    const scanner = scannerWith({});
    const verdict = await scanner.scanResponse({ kind: "json", route: "/api/deals", body: '{"offer":"online casino jackpot"}' });

    expect(verdict.outcome).toBe("refuse");
    expect(verdict.refusal?.reason).toBe("content");
    const formatted = formatHalalRefusal("json", verdict.refusal);
    expect(JSON.parse(formatted.body)).toEqual({
      error: "content_withheld",
      message: "This response was withheld because it did not pass the Resux halal compliance check.",
    });
  });

  it("says the policy could not be loaded, instead of blaming the content", async () => {
    const formatted = formatHalalRefusal("json", { reason: "halal_config_error" });
    const payload = JSON.parse(formatted.body) as { error: string; message: string };
    expect(payload.error).toBe("halal_config_error");
    expect(payload.message).toContain("halal policy could not be loaded");
    expect(payload.message).not.toContain("did not pass the Resux halal compliance check");
  });

  it("names the file that carries the policy, and says adding it resolves the withholding", () => {
    const formatted = formatHalalRefusal("json", { reason: "halal_config_error" });
    const payload = JSON.parse(formatted.body) as { error: string; message: string };
    // Still a refusal, with the same code: this change is the words, not the gate.
    expect(payload.error).toBe("halal_config_error");
    // Every name the loader reads, not just the .ts one: a project whose policy sits in resux.halal.config.js has to
    // recognise its own file in the sentence.
    expect(payload.message).toContain("resux.config.ts/.js/.mjs");
    expect(payload.message).toContain("resux.halal.config.ts/.js/.mjs");
    expect(payload.message).toMatch(/adding that file/i);
  });
});
