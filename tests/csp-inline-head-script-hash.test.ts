import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { renderDocument } from "../src/runtime/index.js";
import { cspAllowsInlineScriptHash, inlineScriptCspHash, sha256Base64 } from "../src/head/csp-hash.js";
import { escapeScriptContent } from "../src/head/utils.js";
import { getInlineScriptCspHash, getResumeBootstrapCspHashes } from "../src/runtime/resume-csp.js";

const nodeHash = (text: string) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

const scripts = (html: string) =>
  [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].map((match) => ({ attrs: match[1], text: match[2] }));

function pageWithInlineScript(text: string, extraHead: Record<string, unknown> = {}) {
  return {
    html: "<main>page</main>",
    payload: { route: { path: "/", params: {}, query: {} }, scopes: {}, modules: {}, config: {} },
    head: { script: [{ key: "inline-analytics", textContent: text }], ...extraHead },
  } as any;
}

const metaCsp = (csp: string) => ({ meta: [{ "http-equiv": "Content-Security-Policy", content: csp }] });

const ANALYTICS = 'window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag("js",new Date());';

describe("sha256Base64", () => {
  it("matches node:crypto across padding boundaries and unicode", () => {
    const inputs = [
      "",
      "a",
      "abc",
      "x".repeat(54),
      "x".repeat(55),
      "x".repeat(56),
      "x".repeat(63),
      "x".repeat(64),
      "x".repeat(65),
      "x".repeat(119),
      "x".repeat(120),
      ANALYTICS,
      "const s = 'é 中文 🙂';",
      "\n\n  trailing newline\n",
      Array.from({ length: 500 }, (_, i) => `token${i}`).join(";"),
    ];
    for (const input of inputs) {
      const expected = createHash("sha256").update(input, "utf8").digest("base64");
      expect(sha256Base64(input)).toBe(expected);
    }
  });
});

describe("getInlineScriptCspHash", () => {
  it("is the sha256 of the text as Resux emits it", () => {
    expect(getInlineScriptCspHash(ANALYTICS)).toBe(nodeHash(ANALYTICS));
    expect(getInlineScriptCspHash(ANALYTICS)).toBe(inlineScriptCspHash(ANALYTICS));
  });

  it("hashes the escaped text, which is what the browser hashes", () => {
    const snippet = 'document.write("</script>");';
    expect(escapeScriptContent(snippet)).toBe('document.write("<\\/script>");');
    expect(getInlineScriptCspHash(snippet)).toBe(nodeHash('document.write("<\\/script>");'));
    expect(getInlineScriptCspHash(snippet)).not.toBe(nodeHash(snippet));
  });

  it("changes when one character of the snippet changes", () => {
    expect(getInlineScriptCspHash(ANALYTICS)).not.toBe(getInlineScriptCspHash(`${ANALYTICS} `));
  });
});

describe("cspAllowsInlineScriptHash", () => {
  const hash = inlineScriptCspHash(ANALYTICS);

  it("accepts the matching hash in script-src, script-src-elem and default-src", () => {
    expect(cspAllowsInlineScriptHash(`script-src 'self' ${hash}`, ANALYTICS)).toBe(true);
    expect(cspAllowsInlineScriptHash(`script-src-elem 'self' ${hash}`, ANALYTICS)).toBe(true);
    expect(cspAllowsInlineScriptHash(`default-src 'self' ${hash}`, ANALYTICS)).toBe(true);
  });

  it("reads script-src-elem before script-src and script-src before default-src", () => {
    expect(cspAllowsInlineScriptHash(`script-src-elem 'self'; script-src ${hash}`, ANALYTICS)).toBe(false);
    expect(cspAllowsInlineScriptHash(`script-src ${hash}; script-src-elem 'self'`, ANALYTICS)).toBe(false);
    expect(cspAllowsInlineScriptHash(`script-src 'self'; default-src ${hash}`, ANALYTICS)).toBe(false);
  });

  it("rejects a hash for different text, other algorithms and hash-less policies", () => {
    expect(cspAllowsInlineScriptHash(`script-src ${inlineScriptCspHash(`${ANALYTICS} `)}`, ANALYTICS)).toBe(false);
    const sha384 = `'sha384-${createHash("sha384").update(ANALYTICS, "utf8").digest("base64")}'`;
    expect(cspAllowsInlineScriptHash(`script-src ${sha384}`, ANALYTICS)).toBe(false);
    expect(cspAllowsInlineScriptHash("script-src 'self'", ANALYTICS)).toBe(false);
    expect(cspAllowsInlineScriptHash("script-src 'self' 'unsafe-inline'", ANALYTICS)).toBe(false);
    expect(cspAllowsInlineScriptHash("", ANALYTICS)).toBe(false);
  });

  it("accepts an upper-case algorithm keyword", () => {
    const upper = hash.replace("sha256", "SHA256");
    expect(cspAllowsInlineScriptHash(`script-src ${upper}`, ANALYTICS)).toBe(true);
  });
});

describe("inline head scripts under a hash-based Content-Security-Policy", () => {
  it("keeps the script and the policy hash equals the hash of the emitted script text", () => {
    const hash = getInlineScriptCspHash(ANALYTICS);
    const html = renderDocument(
      pageWithInlineScript(ANALYTICS, metaCsp(`default-src 'self'; script-src 'self' ${hash}`)),
      "CSP",
    );
    const emitted = scripts(html).filter((script) => script.text.includes("dataLayer"));
    expect(emitted).toHaveLength(1);
    expect(emitted[0].text).toBe(ANALYTICS);
    expect(hash).toBe(nodeHash(emitted[0].text));
    expect(html).toContain(hash);
  });

  it("keeps a script whose text contains a closing tag, hashing the escaped text", () => {
    const snippet = 'document.write("</script><b>x</b>");';
    const hash = getInlineScriptCspHash(snippet);
    const html = renderDocument(pageWithInlineScript(snippet, metaCsp(`script-src ${hash}`)), "CSP");
    const emitted = scripts(html).filter((script) => script.text.includes("document.write"));
    expect(emitted).toHaveLength(1);
    expect(emitted[0].text).toBe('document.write("<\\/script><b>x</b>");');
    expect(hash).toBe(nodeHash(emitted[0].text));
  });

  it("still drops an inline script the policy does not allow", () => {
    const html = renderDocument(pageWithInlineScript(ANALYTICS, metaCsp("script-src 'self'")), "CSP");
    expect(html).not.toContain("dataLayer");
    const hashed = renderDocument(
      pageWithInlineScript(ANALYTICS, metaCsp(`script-src ${getInlineScriptCspHash("other snippet")}`)),
      "CSP",
    );
    expect(hashed).not.toContain("dataLayer");
  });

  it("keeps only the script whose hash is listed", () => {
    const allowed = "console.log('allowed');";
    const blocked = "console.log('blocked');";
    const result = {
      html: "<main>page</main>",
      payload: { route: { path: "/", params: {}, query: {} }, scopes: {}, modules: {}, config: {} },
      head: {
        script: [
          { key: "allowed", textContent: allowed },
          { key: "blocked", textContent: blocked },
        ],
        ...metaCsp(`script-src 'self' ${getInlineScriptCspHash(allowed)}`),
      },
    } as any;
    const html = renderDocument(result, "CSP");
    expect(html).toContain(allowed);
    expect(html).not.toContain(blocked);
  });

  it("keeps external scripts and the framework bootstrap unchanged", () => {
    const hash = getInlineScriptCspHash(ANALYTICS);
    const result = pageWithInlineScript(ANALYTICS, {
      script: [
        { key: "inline-analytics", textContent: ANALYTICS },
        { src: "/assets/app.js", defer: true },
      ],
      ...metaCsp(`script-src 'self' ${hash}`),
    });
    const html = renderDocument(result, "CSP");
    expect(html).toContain('src="/assets/app.js"');
    const bootstrap = scripts(html).find((script) => script.text.includes("__RESUX") || script.text.includes("__RX"));
    if (bootstrap) {
      expect(getResumeBootstrapCspHashes()).toContain(nodeHash(bootstrap.text));
    }
  });
});

describe("unchanged CSP paths", () => {
  it("keeps an inline script when the policy allows unsafe-inline", () => {
    const html = renderDocument(pageWithInlineScript(ANALYTICS, metaCsp("script-src 'self' 'unsafe-inline'")), "CSP");
    expect(html).toContain(ANALYTICS);
  });

  it("keeps an inline script that carries a nonce", () => {
    const result = {
      html: "<main>page</main>",
      payload: { route: { path: "/", params: {}, query: {} }, scopes: {}, modules: {}, config: {} },
      head: {
        script: [{ key: "inline-analytics", textContent: ANALYTICS, nonce: "n-123" }],
        ...metaCsp("script-src 'nonce-n-123'"),
      },
    } as any;
    const html = renderDocument(result, "CSP");
    expect(html).toContain('nonce="n-123"');
    expect(html).toContain(ANALYTICS);
  });

  it("keeps an inline script when no policy is known at render time", () => {
    const html = renderDocument(pageWithInlineScript(ANALYTICS), "CSP");
    expect(html).toContain(ANALYTICS);
  });

  it("keeps the framework bootstrap hashes stable", () => {
    const hashes = getResumeBootstrapCspHashes();
    expect(hashes.length).toBeGreaterThan(0);
    for (const hash of hashes) {
      expect(hash).toMatch(/^'sha256-[A-Za-z0-9+/]+={0,2}'$/);
    }
  });
});
