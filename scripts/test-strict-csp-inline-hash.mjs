// An inline head script of the app itself under a strict script policy, allowed by its sha256 hash.
//
// Three apps, same page:
//   1. header policy with getInlineScriptCspHash(snippet): the snippet runs, no violation.
//   2. control, same policy without that hash: the browser blocks it, so the test notices when it stops detecting.
//   3. the policy as a <meta http-equiv> in the page: the renderer knows the policy and keeps the script only because
//      its hash is listed. Before this change it dropped the script and the app lost it silently.
// Every app also has to resume on the first click, so the hash path must not disturb the framework bootstrap.
// Needs playwright-core and a Chrome/Chromium binary.
import { startBrowserApp } from "./browser-harness.mjs";
import { getInlineScriptCspHash, getResumeBootstrapCspHashes } from "../dist/runtime/resume-csp.js";

const SNIPPET = 'window.__analyticsLoaded=(window.__analyticsLoaded||0)+1;window.dataLayer=window.dataLayer||[];';
const inlineHash = getInlineScriptCspHash(SNIPPET);
const bootstrapHashes = getResumeBootstrapCspHashes();
const base = (script) => `default-src 'self'; script-src 'self' ${script}; style-src 'self' 'unsafe-inline'`;
const withHash = base([...bootstrapHashes, inlineHash].join(" "));
const withoutHash = base(bootstrapHashes.join(" "));

const pageVue = (extraHead) => `<script setup lang="ts">
const count = ref(0);
function increment() { count.value++; }
useHead({ ${extraHead} script: [{ key: "inline-analytics", textContent: ${JSON.stringify(SNIPPET)} }] });
</script>

<template>
  <main><button id="count" @click="increment">Count: {{ count }}</button></main>
</template>
`;

// This script tests the Content-Security-Policy the build emits, not the Halal scanner. The built-output scan is turned
// off here on purpose: a minified name whose normalised form happens to spell a term is a finding about the bundle, not
// about the policy, and a fixture about CSP has no business failing on it. The scanner's own suite is where scanning is
// tested.
const filesWithHeader = (csp) => ({
  "resux.config.ts": `export default defineResuxConfig({
  deploy: { target: "auto" },
  modules: [["resux:security", { contentSecurityPolicy: ${JSON.stringify(csp)} }]],
  runtimeConfig: { public: { appName: "Inline hash CSP" } },
  halalAI: { scanBuiltOutput: false }
})
`,
  "pages/index.vue": pageVue(""),
});

const filesWithMeta = () => ({
  "resux.config.ts": `export default defineResuxConfig({ deploy: { target: "auto" }, halalAI: { scanBuiltOutput: false } })\n`,
  "pages/index.vue": pageVue(`meta: [{ "http-equiv": "Content-Security-Policy", content: ${JSON.stringify(withHash)} }],`),
});

let failed = false;
const check = (condition, label, detail = "") => {
  if (condition) console.log(`[inline-hash] ok   ${label}`);
  else {
    failed = true;
    console.error(`[inline-hash] FAIL ${label}${detail ? `: ${detail}` : ""}`);
  }
};

async function visit(app) {
  const context = await app.browser.newContext();
  const browserPage = await context.newPage();
  await browserPage.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__cspViolations.push(`${event.violatedDirective} ${event.blockedURI || "inline"}`);
    });
  });
  const consoleViolations = [];
  browserPage.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) consoleViolations.push(message.text());
  });
  const response = await browserPage.goto(`http://127.0.0.1:${app.port}/`);
  const html = await response.text();
  const status = response.status();
  const found = await browserPage.waitForSelector("#count", { timeout: 15_000 }).then(() => true).catch(() => false);
  if (!found) console.error(`[inline-hash] debug status=${status} html=${html.slice(0, 600)}`);
  await browserPage.click("#count");
  await browserPage.waitForFunction(() => document.querySelector("#count")?.textContent?.includes("1"), null, { timeout: 4000 })
    .catch(() => {});
  const result = {
    status,
    found,
    html,
    text: await browserPage.textContent("#count"),
    analytics: await browserPage.evaluate(() => window.__analyticsLoaded ?? null),
    reported: await browserPage.evaluate(() => window.__cspViolations),
    consoleViolations,
    header: response.headers()["content-security-policy"] ?? "",
  };
  await context.close();
  return result;
}

let hashApp;
let controlApp;
let metaApp;
try {
  hashApp = await startBrowserApp(filesWithHeader(withHash), "");
  const allowed = await visit(hashApp);
  console.log(`[inline-hash] info header app html ${Buffer.byteLength(allowed.html)} bytes, snippet ${Buffer.byteLength(SNIPPET)} bytes`);
  check(allowed.html.includes(SNIPPET), "the inline script is in the server HTML");
  check(allowed.header === withHash, "the strict policy header is sent");
  check(allowed.reported.length === 0 && allowed.consoleViolations.length === 0, "no CSP violation with the hash in the header policy", [...allowed.reported, ...allowed.consoleViolations].join(" | "));
  check(allowed.analytics === 1, "the inline script ran", String(allowed.analytics));
  check(allowed.text?.includes("1"), "the page still resumes on the first click", String(allowed.text));

  controlApp = await startBrowserApp(filesWithHeader(withoutHash), "");
  const blocked = await visit(controlApp);
  check(blocked.reported.length > 0 || blocked.consoleViolations.length > 0, "control: without the hash the browser blocks the script", [...blocked.reported, ...blocked.consoleViolations].join(" | "));
  check(blocked.analytics === null, "control: and the snippet did not run", String(blocked.analytics));
  check(blocked.text?.includes("1"), "control: the rest of the page still resumes", String(blocked.text));

  metaApp = await startBrowserApp(filesWithMeta(), "");
  const meta = await visit(metaApp);
  check(meta.html.includes(SNIPPET), "meta policy: the renderer kept the hashed inline script");
  check(meta.reported.length === 0 && meta.consoleViolations.length === 0, "meta policy: no CSP violation", [...meta.reported, ...meta.consoleViolations].join(" | "));
  check(meta.analytics === 1, "meta policy: the inline script ran", String(meta.analytics));
  check(meta.text?.includes("1"), "meta policy: the page still resumes on the first click", String(meta.text));
} catch (error) {
  failed = true;
  console.error(`[inline-hash] setup failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
} finally {
  await hashApp?.close(failed);
  await controlApp?.close(failed);
  await metaApp?.close(failed);
}

process.exit(failed ? 1 : 0);
