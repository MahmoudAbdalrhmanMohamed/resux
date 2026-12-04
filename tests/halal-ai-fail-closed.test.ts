import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHalalRuntimeGuard } from "../src/halal-core/runtime/index.js";
import { validateAiResponse } from "../src/halal-core/ai/validateAiResponse.js";
import { parseSecondOpinion, runSecondOpinion, applySecondOpinion } from "../src/halal-core/ai/secondOpinion.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

const ENDPOINT = "https://ai.example/v1/chat/completions";
const SAFE_PAGE = { route: "/news", title: "Weather", payload: { text: "Sunny with light wind today." } };

const okAnswer = (content: unknown) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const allowedJson = JSON.stringify({ status: "allowed", riskLevel: "low", categories: [], confidence: 0.99, reasons: [], recommendedAction: "none" });

function optionalAiGuard(extra: Record<string, unknown> = {}) {
  // Dynamic content is not "required" here: this is the case that used to fall open.
  return createHalalRuntimeGuard({ ai: { enabled: true, endpoint: ENDPOINT, apiKey: "k", ...extra } });
}

beforeEach(() => {
  vi.stubEnv("RESUX_AI_ENDPOINT", "");
  vi.stubEnv("RESUX_AI_API_KEY", "");
  vi.stubEnv("RESUX_AI_TIMEOUT_MS", "");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("runtime AI review fails closed once it is configured", () => {
  it("passes when the AI review works", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => okAnswer(allowedJson)));
    const decision = await optionalAiGuard().checkDynamicPage(SAFE_PAGE);
    expect(decision.allowed).toBe(true);
  });

  const failures: Array<[string, () => Promise<Response>, string]> = [
    ["a network error", async () => { throw new Error("connect ECONNREFUSED"); }, "ai_network_error"],
    ["a provider outage (HTTP 503)", async () => new Response("down", { status: 503 }), "ai_network_error"],
    ["an empty answer", async () => okAnswer(""), "ai_network_error"],
    ["a malformed answer", async () => okAnswer("this is not json"), "ai_error"],
    ["a non-object answer", async () => okAnswer("[1,2]"), "ai_error"],
  ];
  for (const [label, impl, category] of failures) {
    it(`holds the content on ${label} and names the cause`, async () => {
      vi.stubGlobal("fetch", vi.fn(impl));
      const decision = await optionalAiGuard().checkDynamicPage(SAFE_PAGE);
      expect(decision.allowed).toBe(false);
      expect(decision.status).toBe("review_required");
      expect(decision.categories).toContain(category);
      expect(decision.reasons.join(" ")).toMatch(/AI/);
    });
  }

  it("holds the content on a timeout", async () => {
    vi.stubEnv("RESUX_AI_TIMEOUT_MS", "20");
    vi.stubGlobal("fetch", vi.fn((_url: unknown, init: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new Error("aborted")));
    })));
    const decision = await optionalAiGuard().checkDynamicPage(SAFE_PAGE);
    expect(decision.allowed).toBe(false);
    expect(decision.categories).toContain("ai_timeout");
    expect(decision.reasons.join(" ")).toContain("20ms");
  });

  it("holds the content on a bad endpoint", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const decision = await optionalAiGuard({ endpoint: "http://insecure.example/v1" }).checkDynamicPage(SAFE_PAGE);
    expect(decision.allowed).toBe(false);
    expect(decision.categories).toContain("ai_configuration_error");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("holds the content when only one of endpoint and key is set", async () => {
    const noKey = await createHalalRuntimeGuard({ ai: { enabled: true, endpoint: ENDPOINT } }).checkDynamicPage(SAFE_PAGE);
    expect(noKey.allowed).toBe(false);
    expect(noKey.reasons.join(" ")).toContain("RESUX_AI_API_KEY");
    const noEndpoint = await createHalalRuntimeGuard({ ai: { enabled: true, apiKey: "k" } }).checkDynamicPage(SAFE_PAGE);
    expect(noEndpoint.allowed).toBe(false);
    expect(noEndpoint.reasons.join(" ")).toContain("RESUX_AI_ENDPOINT");
  });

  it("cannot be swallowed by requireForDynamicContent: false or requireForAds: false", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 500 })));
    const page = await optionalAiGuard({ requireForDynamicContent: false }).checkDynamicPage(SAFE_PAGE);
    expect(page.allowed).toBe(false);
    const ad = await optionalAiGuard({ requireForAds: false }).checkAd({ id: "a", title: "Shoes", text: "Comfortable shoes.", url: "https://shop.example/s", advertiser: "Shop" });
    expect(ad.allowed).toBe(false);
  });

  it("does not repeat the model's own text in the failure reason", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => okAnswer("SECRET-MODEL-TEXT {oops")));
    const decision = await optionalAiGuard().checkDynamicPage(SAFE_PAGE);
    expect(decision.allowed).toBe(false);
    expect(JSON.stringify(decision)).not.toContain("SECRET-MODEL-TEXT");
  });

  it("keeps the existing behaviour for a project that never configured AI (open item)", async () => {
    const decision = await createHalalRuntimeGuard({}).checkDynamicPage(SAFE_PAGE);
    expect(decision.allowed).toBe(true);
    const ad = await createHalalRuntimeGuard({}).checkAd({ id: "a", title: "Shoes", text: "Comfortable shoes.", url: "https://shop.example/s", advertiser: "Shop" });
    expect(ad.allowed).toBe(false);
    expect(ad.categories).toContain("unverified_ad");
  });
});

describe("validateAiResponse wording", () => {
  it("never echoes parser output", () => {
    const result = validateAiResponse("SECRET-MODEL-TEXT {oops");
    expect(result.status).toBe("review_required");
    expect(result.categories).toContain("ai_error");
    expect(result.reasons.join(" ")).not.toContain("SECRET-MODEL-TEXT");
  });
});

describe("build-time second opinion names the cause", () => {
  const scanned = { contentTexts: [{ file: "pages/index.vue", text: "A news report about how a casino was fined last year" }] };
  const warning = () => evaluateRules({ routes: ["/"], pages: [], components: [], metadata: {}, envNames: [], dependencies: {}, i18nWords: [], endpoints: [], ...scanned }, { projectType: "news" });
  const fetchWith = (impl: () => Promise<Response>) => impl as unknown as typeof fetch;
  const run = (impl: () => Promise<Response>) => runSecondOpinion(warning(), scanned, {}, { endpoint: ENDPOINT, apiKey: "k", fetchImpl: fetchWith(impl) });

  it("escalates with the cause for each failure mode", async () => {
    expect(warning().status).toBe("warning");
    const cases: Array<[() => Promise<Response>, string]> = [
      [async () => { throw new Error("connect ECONNREFUSED"); }, "ECONNREFUSED"],
      [async () => new Response("x", { status: 502 }), "status 502"],
      [async () => okAnswer("not json at all"), "not valid JSON"],
    ];
    for (const [impl, cause] of cases) {
      const outcome = await run(impl);
      const report = applySecondOpinion(warning(), outcome);
      expect(report.status).toBe("review_required");
      expect(report.reasons.join(" ")).toContain(cause);
    }
  });

  it("escalates when no key is configured", async () => {
    const outcome = await runSecondOpinion(warning(), scanned, {}, {});
    expect(applySecondOpinion(warning(), outcome).reasons.join(" ")).toContain("not configured");
  });

  it("parseSecondOpinion does not echo the answer", () => {
    expect(() => parseSecondOpinion("SECRET-MODEL-TEXT {oops")).toThrow("model answer is not valid JSON");
  });
});
