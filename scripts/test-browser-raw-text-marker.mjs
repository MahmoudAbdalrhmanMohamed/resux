// Browser test for a binding inside a raw-text element the client renders itself. The client builds a span for an
// interpolation, but inside a textarea, title or option a span is not an element at all: the parser reads it as text,
// and the page shows the marker. 1.8.0 shipped that; 1.8.1 stopped it with the raw-text fold and nothing has guarded
// it since. The app is built from the packed framework, so run `npm run build` before this.
import { startBrowserApp } from "./browser-harness.mjs";

const files = {
  "pages/rf-raw.vue": `<script setup lang="ts">
const msg = ref('hello')
const show = ref(false)
function reveal() { show.value = true }
</script>
<template>
  <main>
    <div id="host"><textarea v-if="show" id="note">{{ msg }}</textarea></div>
    <div id="control"><p v-if="show" id="para">{{ msg }}</p></div>
    <button id="reveal" @click="reveal">reveal</button>
  </main>
</template>
`,
};

let app;
let failed = false;
const check = (label, ok, detail) => {
  if (!ok) { failed = true; console.error(`FAIL ${label}: ${detail}`); }
  else console.log(`ok   ${label}`);
};

try {
  app = await startBrowserApp(files, "rf-raw");
  const page = await app.browser.newPage();
  await page.goto(`http://127.0.0.1:${app.port}/rf-raw`);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await page.click("#reveal").catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (await page.locator("#note").count()) break;
  }
  if (!(await page.locator("#note").count())) throw new Error("the conditional textarea never rendered");

  const note = await page.evaluate(() => document.getElementById("note")?.value ?? "");
  check("the textarea shows the value", note.trim() === "hello", JSON.stringify(note));
  check("the textarea shows no resume marker", !/data-rx-text/.test(note), JSON.stringify(note));
  const text = await page.evaluate(() => document.body.innerText);
  check("no marker anywhere in the visible text", !/data-rx-text/.test(text), JSON.stringify(text.slice(0, 200)));
  const para = await page.evaluate(() => document.getElementById("para")?.textContent ?? "");
  check("the control paragraph still renders its value", para.trim() === "hello", JSON.stringify(para));
} catch (error) {
  failed = true;
  console.error(`FAIL harness: ${error?.message ?? error}`);
} finally {
  await app?.close();
  process.exit(failed ? 1 : 0);
}
