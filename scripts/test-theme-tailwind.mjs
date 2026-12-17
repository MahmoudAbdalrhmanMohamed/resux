// Tailwind integration for resuxjs/theme: loads real Tailwind v3 (darkMode "selector") and v4 (@custom-variant dark)
// CSS in Chromium and checks that `dark:` utilities follow the theme.
//
// The CSS is committed (tests/fixtures/theme-tailwind) rather than compiled here. It used to compile, which meant
// `npm install tailwindcss@3.4.17` and `tailwindcss@4 @tailwindcss/cli@4` inside the browser job - a live registry
// install inside Browser resumability, one of the four required checks, and the same shape that reddened ten jobs on
// 2026-12-17 when a package published mid-run. Each fixture carries a header naming the Tailwind version it was built
// with, this script refuses to run when that disagrees with TAILWIND_VERSIONS, and
// `npm run update:theme-tailwind-fixtures` is the only place that installs Tailwind.
import { startBrowserApp } from "./browser-harness.mjs";
import { THEME_TAILWIND_FIXTURES, readThemeTailwindFixture } from "./lib/theme-tailwind-fixtures.mjs";

const html = `<div id="tw" class="bg-white dark:bg-black">tw</div>`;
const page = (attribute) => ({
  "resux.config.ts": `export default defineResuxConfig({
  deploy: { target: "auto" },
  modules: ["resux:security", ["resuxjs/theme", { attribute: "${attribute}", themeColor: { light: "#ffffff", dark: "#000000" } }]],
  runtimeConfig: { public: { appName: "Tailwind Theme" } }
})
`,
  "pages/index.vue": `<script setup lang="ts">
import { ref } from "resuxjs";
import { useTheme } from "resuxjs/theme";
const count = ref(0);
function increment() { count.value++; }
function toggle() { useTheme().toggle(); }
</script>

<template>
  <main>
    <div id="tw" class="bg-white dark:bg-black">tw</div>
    <button id="count" @click="increment">Count: {{ count }}</button>
    <button id="toggle" @click="toggle">Toggle</button>
  </main>
</template>
`,
});

let failed = false;
const check = (condition, label, detail = "") => {
  if (condition) console.log(`[theme-tailwind] ok   ${label}`);
  else {
    failed = true;
    console.error(`[theme-tailwind] FAIL ${label}${detail ? `: ${detail}` : ""}`);
  }
};

const repoRoot = process.cwd();

for (const variant of THEME_TAILWIND_FIXTURES) {
  let app;
  try {
    // Throws when the fixture's own header disagrees with TAILWIND_VERSIONS, so a stale fixture fails here rather than
    // asserting behaviour of a version nobody chose.
    const css = await readThemeTailwindFixture(repoRoot, variant);
    check(/dark\\:bg-black/.test(css), `${variant.name}: fixture contains the dark: utility`);

    app = await startBrowserApp(page(variant.attribute), "");
    const base = `http://127.0.0.1:${app.port}`;
    const bg = (p) => p.evaluate(() => getComputedStyle(document.querySelector("#tw")).backgroundColor);
    for (const scheme of ["dark", "light"]) {
      const context = await app.browser.newContext({ colorScheme: scheme });
      const p = await context.newPage();
      const errors = [];
      p.on("pageerror", (e) => errors.push(String(e)));
      await p.goto(`${base}/`);
      await p.addStyleTag({ content: css });
      check((await bg(p)) === (scheme === "dark" ? "rgb(0, 0, 0)" : "rgb(255, 255, 255)"), `${variant.name}: system ${scheme} drives dark: utilities`);
      await p.click("#count");
      await p.waitForFunction(() => document.querySelector("#count")?.textContent?.includes("1"), null, { timeout: 5000 }).catch(() => {});
      check((await p.textContent("#count"))?.includes("1"), `${variant.name}: counter still resumes`);
      await p.click("#toggle");
      await p.waitForFunction((want) => getComputedStyle(document.querySelector("#tw")).backgroundColor === want, scheme === "dark" ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)", { timeout: 5000 }).catch(() => {});
      check((await bg(p)) === (scheme === "dark" ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)"), `${variant.name}: toggle flips the dark: utilities (from ${scheme})`);
      if (variant.attribute === "data-theme") {
        check((await p.evaluate(() => document.documentElement.getAttribute("data-theme"))) === (scheme === "dark" ? "light" : "dark"), `${variant.name}: data-theme attribute is set`);
      }
      check(errors.length === 0, `${variant.name}: no page errors`, errors.join(" | "));
      await context.close();
    }
  } catch (error) {
    failed = true;
    console.error(`[theme-tailwind] setup failed for ${variant.name}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  } finally {
    await app?.close(failed);
  }
}

process.exit(failed ? 1 : 0);
