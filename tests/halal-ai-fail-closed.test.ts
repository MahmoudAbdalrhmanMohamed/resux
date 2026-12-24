import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHalalRuntimeGuard } from "../src/halal-core/runtime/index.js";
import { validateAiResponse } from "../src/halal-core/ai/validateAiResponse.js";
import { parseSecondOpinion, runSecondOpinion, applySecondOpinion } from "../src/halal-core/ai/secondOpinion.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

const ENDPOINT = "https://ai.example/v1/chat/completions";
/** The endpoint the runtime cases talk to: a real loopback server, because the guard resolves and pins the address. */
let runtimeEndpoint = ENDPOINT;
const SAFE_PAGE = { route: "/news", title: "Weather", payload: { text: "Sunny with light wind today." } };

const okAnswer = (content: unknown) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const allowedJson = JSON.stringify({ status: "allowed", riskLevel: "low", categories: [], confidence: 0.99, reasons: [], recommendedAction: "none" });

function optionalAiGuard(extra: Record<string, unknown> = {}) {
  // Dynamic content is not "required" here: this is the case that used to fall open.
  return createHalalRuntimeGuard({ ai: { enabled: true, endpoint: runtimeEndpoint, apiKey: "k", ...extra } });
}

type EndpointMode = "ok" | "empty" | "malformed" | "nonobject" | "secret" | "503" | "hang";
let endpointMode: EndpointMode = "ok";
let endpoint: Server;
let closedPort = 0;

beforeAll(async () => {
  endpoint = createServer((request, response) => {
    if (endpointMode === "hang") {
      return;
    }
    if (endpointMode === "503") {
      response.writeHead(503);
      response.end("down");
      return;
    }
    const content = endpointMode === "ok"
      ? allowedJson
      : endpointMode === "empty"
        ? ""
        : endpointMode === "malformed"
          ? "this is not json"
          : endpointMode === "nonobject"
            ? "[1,2]"
            : "SECRET-MODEL-TEXT {oops";
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  runtimeEndpoint = `http://127.0.0.1:${(endpoint.address() as AddressInfo).port}/v1/chat/completions`;

  // A port nothing listens on, for the connection-refused case.
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  closedPort = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});

afterAll(async () => {
  await new Promise<void>((resolve) => endpoint?.close(() => resolve()));
});

beforeEach(() => {
  endpointMode = "ok";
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
    const decision = await optionalAiGuard().checkDynamicPage(SAFE_PAGE);
    expect(decision.allowed).toBe(true);
  });

  const failures: Array<[string, EndpointMode, string]> = [
    ["a provider outage (HTTP 503)", "503", "ai_network_error"],
    ["an empty answer", "empty", "ai_network_error"],
    ["a malformed answer", "malformed", "ai_error"],
    ["a non-object answer", "nonobject", "ai_error"],
  ];
  for (const [label, mode, category] of failures) {
    it(`holds the content on ${label} and names the cause`, async () => {
      endpointMode = mode;
      const decision = await optionalAiGuard().checkDynamicPage(SAFE_PAGE);
      expect(decision.allowed).toBe(false);
      expect(decision.status).toBe("review_required");
      expect(decision.categories).toContain(category);
      expect(decision.reasons.join(" ")).toMatch(/AI/);
    });
  }

  it("holds the content on a network error and names the cause", async () => {
    const decision = await optionalAiGuard({ endpoint: `http://127.0.0.1:${closedPort}/v1/chat/completions` })
      .checkDynamicPage(SAFE_PAGE);
    expect(decision.allowed).toBe(false);
    expect(decision.status).toBe("review_required");
    expect(decision.categories).toContain("ai_network_error");
    expect(decision.reasons.join(" ")).toMatch(/AI/);
  });

  it("holds the content on a timeout", async () => {
    endpointMode = "hang";
    vi.stubEnv("RESUX_AI_TIMEOUT_MS", "20");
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
    endpointMode = "503";
    const page = await optionalAiGuard({ requireForDynamicContent: false }).checkDynamicPage(SAFE_PAGE);
    expect(page.allowed).toBe(false);
    const ad = await optionalAiGuard({ requireForAds: false }).checkAd({ id: "a", title: "Shoes", text: "Comfortable shoes.", url: "https://shop.example/s", advertiser: "Shop" });
    expect(ad.allowed).toBe(false);
  });

  it("does not repeat the model's own text in the failure reason", async () => {
    endpointMode = "secret";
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
