// Resux under a strict script policy: `script-src 'self'` plus the sha256 of the static resume bootstrap, no
// 'unsafe-inline' and no nonce. The page must resume on the first click, the eager page must boot, and no
// script violation may be reported. A control app whose policy lacks the hashes must be blocked, so the test
// would notice if it stopped detecting anything. Needs playwright-core and a Chrome/Chromium binary.
import { startBrowserApp } from "./browser-harness.mjs";
import { getResumeBootstrapCspHashes } from "../dist/runtime/resume-csp.js";

const hashes = getResumeBootstrapCspHashes();
const strict = `default-src 'self'; script-src 'self' ${hashes.join(" ")}; style-src 'self' 'unsafe-inline'`;
const control = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'";

const filesFor = (csp) => ({
  "resux.config.ts": `export default defineResuxConfig({
  deploy: { target: "auto" },
  modules: [["resux:security", { contentSecurityPolicy: ${JSON.stringify(csp)} }]],
  runtimeConfig: { public: { appName: "Strict CSP" } }
})
`,
  "pages/index.vue": `<script setup lang="ts">
const count = ref(0);
function increment() { count.value++; }
</script>

<template>
  <main><button id="count" @click="increment">Count: {{ count }}</button><a id="to-teleport" href="/teleport">teleport</a></main>
</template>
`,
  "pages/teleport.vue": `<script setup lang="ts">
const open = ref(false);
function toggle() { open.value = !open.value; }
</script>

<template>
  <main><button id="toggle" @click="toggle">Toggle</button><Teleport to="body"><p id="teleported">{{ open ? "open" : "closed" }}</p></Teleport></main>
</template>
`,
});

let failed = false;
const check = (condition, label, detail = "") => {
  if (condition) console.log(`[strict-csp] ok   ${label}`);
  else {
    failed = true;
    console.error(`[strict-csp] FAIL ${label}${detail ? `: ${detail}` : ""}`);
  }
};

async function visit(app, route, selector, expectAfterClick, clickSelector) {
  const context = await app.browser.newContext();
  const page = await context.newPage();
  const violations = [];
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__cspViolations.push(`${event.violatedDirective} ${event.blockedURI || "inline"}`);
    });
  });
  page.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
  });
  const response = await page.goto(`http://127.0.0.1:${app.port}${route}`);
  const html = await response.text();
  await page.waitForSelector(selector, { timeout: 15_000 });
  await page.click(clickSelector ?? selector);
  await page.waitForFunction(
    ([sel, text]) => document.querySelector(sel)?.textContent?.includes(text),
    [expectAfterClick.selector, expectAfterClick.text],
    { timeout: 4000 },
  ).catch(() => {});
  const text = await page.textContent(expectAfterClick.selector);
  const reported = await page.evaluate(() => window.__cspViolations);
  const header = response.headers()["content-security-policy"];
  await context.close();
  return { html, text, violations, reported, header };
}

let strictApp;
let controlApp;
try {
  strictApp = await startBrowserApp(filesFor(strict), "");
  const index = await visit(strictApp, "/", "#count", { selector: "#count", text: "1" });
  check(index.header === strict, "the strict policy header is sent");
  check(!index.header.includes("unsafe-inline") || !/script-src[^;]*unsafe-inline/.test(index.header), "script-src has no 'unsafe-inline'");
  check(!/window\.__RESUX__=/.test(index.html), "the page has no inline payload assignment");
  check(index.text?.includes("1"), "the counter resumes on the first click under the strict policy", String(index.text));
  check(index.violations.length === 0 && index.reported.length === 0, "no CSP violations on the interaction page", [...index.violations, ...index.reported].join(" | "));

  const teleport = await visit(strictApp, "/teleport", "#toggle", { selector: "#teleported", text: "open" });
  check(teleport.text?.includes("open"), "the teleport page resumes under the strict policy", String(teleport.text));
  check(teleport.violations.length === 0 && teleport.reported.length === 0, "no CSP violations on the teleport page", [...teleport.violations, ...teleport.reported].join(" | "));
  console.log(`[strict-csp] info teleport page boot: ${teleport.html.includes('src="/__resux/runtime-client.mjs"') ? "eager" : "interaction"}`);

  // The control app is built to NOT resume: its policy blocks the bootstrap, which is what the two checks below assert.
  // The resume preflight would be asserting the opposite of this case's subject, so it is off here and nowhere else.
  controlApp = await startBrowserApp(filesFor(control), "", { resumeProbe: false });
  const blocked = await visit(controlApp, "/", "#count", { selector: "#count", text: "1" });
  check(blocked.violations.length > 0 || blocked.reported.length > 0, "control: a policy without the hashes reports a violation");
  check(!blocked.text?.includes("1"), "control: and the counter does not resume", String(blocked.text));
} catch (error) {
  failed = true;
  console.error(`[strict-csp] setup failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
} finally {
  await strictApp?.close(failed);
  await controlApp?.close(failed);
}

process.exit(failed ? 1 : 0);
