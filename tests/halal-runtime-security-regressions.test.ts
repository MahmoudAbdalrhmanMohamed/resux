import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createHalalRuntimeGuard,
  createRuntimeContentFingerprint,
  createSignedHalalRuntimeDecision,
} from "../src/halal-core/runtime/index.js";

const REVIEW_SECRET = "resux-runtime-review-secret-at-least-32-characters";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// A real loopback AI endpoint, because the guarded fetch resolves and pins the address itself.
const aiEndpoint = { answer: "" };
let aiServer: Server;
let aiEndpointUrl = "";
let offlinePort = 0;

beforeAll(async () => {
  aiServer = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(aiEndpoint.answer);
  });
  await new Promise<void>((resolve) => aiServer.listen(0, "127.0.0.1", resolve));
  aiEndpointUrl = `http://127.0.0.1:${(aiServer.address() as AddressInfo).port}/v1/chat/completions`;

  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  offlinePort = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});

afterAll(async () => {
  await new Promise<void>((resolve) => aiServer?.close(() => resolve()));
});

describe("halal runtime security regressions", () => {
  it("does not hide prohibited local content behind sensitive-looking keys", async () => {
    const guard = createHalalRuntimeGuard({ ai: { enabled: false } });

    const decision = await guard.checkDynamicPage({
      route: "/user-content",
      payload: {
        apiToken: "Join our online casino jackpot and place a betting order.",
      },
    });

    expect(decision.status).toBe("blocked");
    expect(decision.allowed).toBe(false);
    expect(decision.categories).toContain("haram_business");
  });

  it("fails closed when runtime content exceeds the configured scan limit", async () => {
    const guard = createHalalRuntimeGuard({
      ai: { enabled: false },
      maxContentCharacters: 64,
    });

    const decision = await guard.checkDynamicPage({
      route: "/large-payload",
      text: "Safe content ".repeat(40),
    });

    expect(decision.status).toBe("review_required");
    expect(decision.allowed).toBe(false);
    expect(decision.categories).toContain("runtime_content_truncated");
  });

  it("fails closed for unreadable runtime properties even with a signed allow review", async () => {
    const payload: Record<string, unknown> = {
      visible: "Safe visible content.",
    };
    Object.defineProperty(payload, "hidden", {
      enumerable: true,
      get() {
        throw new Error("unreadable runtime value");
      },
    });

    const content = {
      kind: "dynamic_page" as const,
      route: "/unreadable-content",
      payload,
    };
    const signed = createSignedHalalRuntimeDecision(content, {
      status: "allowed",
      reason: "This fixture must not bypass incomplete inspection.",
      reviewerId: "reviewer-01",
    }, REVIEW_SECRET);
    const guard = createHalalRuntimeGuard({
      ai: { enabled: false },
      reviewSecret: REVIEW_SECRET,
      reviewedDecisions: [signed],
    });

    const decision = await guard.check(content);

    expect(decision.status).toBe("review_required");
    expect(decision.allowed).toBe(false);
    expect(decision.categories).toContain("runtime_content_uninspectable");
    expect(decision.source).toBe("local_rules");
  });

  it("fails closed when runtime content exceeds the serializer depth limit", async () => {
    const payload: Record<string, unknown> = {};
    let cursor = payload;
    for (let depth = 0; depth < 140; depth += 1) {
      const next: Record<string, unknown> = {};
      cursor.next = next;
      cursor = next;
    }

    const guard = createHalalRuntimeGuard({ ai: { enabled: false } });
    const decision = await guard.checkDynamicPage({
      route: "/deep-content",
      payload,
    });

    expect(decision.status).toBe("review_required");
    expect(decision.allowed).toBe(false);
    expect(decision.categories).toContain("runtime_content_uninspectable");
  });

  it("fingerprints the complete unredacted content", () => {
    const sharedPrefix = "safe-prefix-".repeat(2_000);
    const first = {
      kind: "dynamic_page" as const,
      route: "/large-review",
      payload: {
        apiToken: "token_aaaaaaaaaaaaaaaaaaaaaaaa",
        content: `${sharedPrefix}first-tail`,
      },
    };
    const second = {
      ...first,
      payload: {
        apiToken: "token_bbbbbbbbbbbbbbbbbbbbbbbb",
        content: `${sharedPrefix}second-tail`,
      },
    };

    expect(createRuntimeContentFingerprint(first)).not.toBe(createRuntimeContentFingerprint(second));
  });

  it("uses the newest valid reviewed decision instead of array order", async () => {
    vi.useFakeTimers();
    const content = {
      kind: "dynamic_page" as const,
      route: "/reviewed-page",
      text: "A safe reviewed page.",
    };

    vi.setSystemTime(new Date("2026-08-06T08:00:00.000Z"));
    const olderAllowed = createSignedHalalRuntimeDecision(content, {
      status: "allowed",
      reason: "Initial approval.",
      reviewerId: "reviewer-01",
    }, REVIEW_SECRET);
    vi.setSystemTime(new Date("2026-08-06T09:00:00.000Z"));
    const newerBlocked = createSignedHalalRuntimeDecision(content, {
      status: "blocked",
      reason: "Approval was revoked after destination review.",
      reviewerId: "reviewer-02",
    }, REVIEW_SECRET);

    const guard = createHalalRuntimeGuard({
      ai: { enabled: false },
      reviewSecret: REVIEW_SECRET,
      reviewedDecisions: [olderAllowed, newerBlocked],
    });
    const decision = await guard.check(content);

    expect(decision.status).toBe("blocked");
    expect(decision.allowed).toBe(false);
    expect(decision.source).toBe("reviewed_memory");
    expect(decision.reasons[0]).toContain("reviewer-02");
  });

  it("holds dynamic content when configured AI fails, even when AI is not required", async () => {
    // Nothing listens on this loopback port, so the request fails the way an offline AI service does.
    const guard = createHalalRuntimeGuard({
      ai: {
        endpoint: `http://127.0.0.1:${offlinePort}/v1/chat/completions`,
        apiKey: "test-api-key",
      },
    });

    const decision = await guard.checkDynamicPage({
      route: "/library/books",
      title: "Library books",
      payload: { books: [{ title: "Learning TypeScript" }] },
    });

    expect(decision.status).toBe("review_required");
    expect(decision.allowed).toBe(false);
    expect(decision.categories).toContain("ai_network_error");
  });

  it("keeps confidence attached to the dominant AI decision", async () => {
    const answer = {
      status: "blocked",
      riskLevel: "high",
      categories: ["contextual_block"],
      confidence: 0.42,
      reasons: ["The destination promotes a prohibited activity."],
      recommendedAction: "Do not render this content.",
    };
    aiEndpoint.answer = JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] });
    const guard = createHalalRuntimeGuard({
      ai: {
        endpoint: aiEndpointUrl,
        apiKey: "test-api-key",
      },
    });

    const decision = await guard.checkDynamicPage({
      route: "/offers/contextual",
      title: "Contextual offer",
      text: "A locally neutral description.",
    });

    expect(decision.status).toBe("blocked");
    expect(decision.confidence).toBe(0.42);
    expect(decision.source).toBe("local_and_ai");
  });
});
