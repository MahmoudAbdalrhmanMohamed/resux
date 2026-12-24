import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchIconifyIcon } from "../src/icons/api-fetcher.ts";
import { classifyRuntimeContentWithAi } from "../src/halal-core/ai/classifyRuntimeContent.ts";

// Both of these fetch a URL the project configured: the Iconify provider, and the AI endpoint the runtime classifier
// posts to. A self-hosted Iconify and a local model on localhost are both documented setups, so the guard grants the
// carve-out when the configured URL is itself loopback, and refuses every other private address.
//
// The two transports differ on redirects, and the difference is stated rather than hidden: the classifier's request is
// made by the server-side transport, which pins the address it validated and re-validates every hop, so a redirect to
// another private address is refused; the icon is fetched by the reader's own browser, which follows redirects itself
// and cannot inspect the hops, so a provider behind a proxy or a CDN keeps working.

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>';
const classification = JSON.stringify({
  status: "allowed",
  riskLevel: "low",
  categories: [],
  confidence: 0.9,
  reasons: ["nothing prohibited"],
  recommendedAction: "render",
});

const hits: string[] = [];
let provider: Server;
let providerPort = 0;
let otherPort = 0;
let otherHits: string[] = [];

beforeAll(async () => {
  const other = createServer((request, response) => {
    otherHits.push(request.url ?? "");
    response.writeHead(200, { "content-type": "image/svg+xml" });
    response.end(SVG);
  });
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  otherPort = (other.address() as AddressInfo).port;
  (globalThis as Record<string, unknown>).__otherProbe = other;

  provider = createServer((request, response) => {
    hits.push(request.url ?? "");
    if (request.url?.startsWith("/redirect/")) {
      response.writeHead(302, { location: `http://127.0.0.1:${otherPort}/stolen.svg` });
      response.end();
      return;
    }
    if (request.url?.startsWith("/v1/classify")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: classification } }] }));
      return;
    }
    if (request.url?.startsWith("/v1/redirect")) {
      response.writeHead(302, { location: `http://127.0.0.1:${otherPort}/stolen.json` });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "image/svg+xml" });
    response.end(SVG);
  });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  providerPort = (provider.address() as AddressInfo).port;
});

afterAll(async () => {
  const other = (globalThis as Record<string, unknown>).__otherProbe as Server | undefined;
  await new Promise<void>((resolve) => provider?.close(() => resolve()));
  await new Promise<void>((resolve) => other?.close(() => resolve()));
});

describe("a self-hosted icon provider", () => {
  it("is fetched when the configured provider is itself loopback", async () => {
    hits.length = 0;
    const icon = await fetchIconifyIcon("mdi:home", `http://127.0.0.1:${providerPort}`);
    expect(icon, `hits: ${JSON.stringify(hits)}`).not.toBeNull();
    expect(hits[0]).toBe("/mdi/home.svg");
  });

  it("follows a redirect, because a browser follows redirects it cannot inspect", async () => {
    otherHits = [];
    // The provider answers 302 for this path. The icon is fetched in the browser, which follows it: `redirect: "follow"`
    // is the only setting that lets a self-hosted provider behind a proxy or a CDN work at all, and a browser cannot
    // validate a hop it never sees. The request comes from the reader's own browser to a URL the page named, and a
    // browser does not let a page read a private address the page was not served from. The server-side transport is
    // where a hop is re-validated, and the classifier case below holds it to that.
    const icon = await fetchIconifyIcon("redirect:stolen", `http://127.0.0.1:${providerPort}`);
    expect(icon).not.toBeNull();
    expect(otherHits).toEqual(["/stolen.svg"]);
  });
});

describe("the runtime classifier's AI endpoint", () => {
  const content = { kind: "page" as const, route: "/", title: "x" };
  const localResult = { status: "allowed" as const, riskLevel: "low" as const, categories: [], confidence: 1, reasons: [], matchedFiles: [], matchedSnippets: [], recommendedAction: "render" };

  it("is fetched when the configured endpoint is localhost", async () => {
    const result = await classifyRuntimeContentWithAi(content, "text", localResult, {
      endpoint: `http://127.0.0.1:${providerPort}/v1/classify`,
      apiKey: "test-key",
    });
    expect(result?.status).toBe("allowed");
  });

  it("is refused when the configured endpoint redirects to another private address", async () => {
    otherHits = [];
    const result = await classifyRuntimeContentWithAi(content, "text", localResult, {
      endpoint: `http://127.0.0.1:${providerPort}/v1/redirect`,
      apiKey: "test-key",
    });
    expect(result?.status).toBe("review_required");
    expect(result?.categories).toContain("ai_network_error");
    expect(otherHits).toEqual([]);
  });

  it("is refused when it points at a private address the project did not configure", async () => {
    const result = await classifyRuntimeContentWithAi(content, "text", localResult, {
      endpoint: "https://169.254.169.254/latest/meta-data/",
      apiKey: "test-key",
    });
    expect(result?.status).toBe("review_required");
    expect(result?.reasons.join(" ")).toMatch(/local or private network target/);
  });
});
