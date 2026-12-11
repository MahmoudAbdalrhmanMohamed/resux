// Browser test for void elements the client runtime creates itself. The client builds HTML strings and inserts them,
// and a stray closing tag is not inert in a real browser: the parser turns </br> into another <br>, so a conditional
// <br> would render twice. The div/span block in the same fixture is the control: it renders the same way whether or
// not the void rule is right, which is what makes the br result mean something.
//
// The app is built from the packed framework, so this only sees source changes after `npm run build`.
import { startBrowserApp } from "./browser-harness.mjs";

const files = {
  "pages/rf-void.vue": `<script setup lang="ts">
const showVoid = ref(false)
const showElem = ref(false)
function reveal() { showVoid.value = true; showElem.value = true }
</script>
<template>
  <main>
    <div id="void-host"><br v-if="showVoid" class="v-br" /><img v-if="showVoid" class="v-img" src="/__resux/px.svg" alt="i" /></div>
    <div id="elem-host"><div v-if="showElem" class="e-div">d</div><span v-if="showElem" class="e-span">s</span></div>
    <button id="reveal" @click="reveal">reveal</button>
  </main>
</template>
`,
  "public/__resux/px.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>`,
};

let app;
let failed = false;
const check = (label, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) { failed = true; console.error(`FAIL ${label}: expected ${e}, got ${a}`); }
  else console.log(`ok   ${label}`);
};

try {
  app = await startBrowserApp(files, "rf-void");
  const page = await app.browser.newPage();
  await page.goto(`http://127.0.0.1:${app.port}/rf-void`);
  // The click can land before the client runtime has bound the handler, so retry until the block renders.
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await page.click("#reveal").catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (await page.locator("br.v-br").count()) break;
  }
  if (!(await page.locator("br.v-br").count())) throw new Error("the conditional block never rendered");

  // br is the discriminating assertion: the parser rewrites a stray </br> into another <br>, so a renderer that emits
  // a closing tag for it shows two. img stays in the fixture as the control for the opposite case - the parser ignores
  // a stray </img>, so its count cannot fail and proves nothing about this fix.
  check("one br created by the client", await page.locator("br").count(), 1);
  check("one img created by the client (control, cannot discriminate)", await page.locator("img").count(), 1);
  check("the control div renders once", await page.locator(".e-div").count(), 1);
  check("the control span renders once", await page.locator(".e-span").count(), 1);
  check("the void host markup carries no stray closing tag", await page.evaluate(() => document.getElementById("void-host")?.innerHTML ?? ""), '<span data-rx-block="s2:b0"><br class="v-br"></span><span data-rx-block="s2:b1"><img class="v-img" src="/__resux/px.svg" alt="i"></span>');
} catch (error) {
  failed = true;
  console.error(`FAIL harness: ${error?.message ?? error}`);
} finally {
  await app?.close();
  process.exit(failed ? 1 : 0);
}
