// Browser test for v-model on <select> and on a text input: the empty-string option, the initial value, picking an
// option, a programmatic change and a programmatic reset to an empty string. Builds a real app from the packed framework and drives it in Chromium, like test-browser.mjs.
import { startBrowserApp } from "./browser-harness.mjs";

const files = {
  "pages/bt-select.vue": `<script setup lang="ts">
const empty = ref('')
const picked = ref('b')
function setC() { picked.value = 'c' }
function clear() { empty.value = ''; who.value = '' }
const who = ref('Ann')
</script>
<template>
  <main>
    <select id="e" v-model="empty"><option value="">Choose</option><option value="x">X</option><option value="y">Y</option></select>
    <p id="ev">[{{ empty }}]</p>
    <select id="p" v-model="picked"><option value="a">A</option><option value="b">B</option><option value="c">C</option></select>
    <p id="pv">[{{ picked }}]</p>
    <input id="n" v-model="who" />
    <p id="nv">[{{ who }}]</p>
    <button id="setc" @click="setC">c</button>
    <button id="clear" @click="clear">clear</button>
  </main>
</template>
`,
};

let app;
let failed = false;
const check = (label, actual, expected) => {
  if (actual !== expected) {
    failed = true;
    console.error(`FAIL ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  } else {
    console.log(`ok   ${label}`);
  }
};

try {
  app = await startBrowserApp(files, "bt-select");
  const url = `http://127.0.0.1:${app.port}/bt-select`;
  const sel = (page, id) => page.$eval(id, (el) => ({ value: el.value, text: el.options[el.selectedIndex]?.text ?? null }));

  // Server HTML with JavaScript off: what the browser shows before hydration.
  const noJs = await app.browser.newContext({ javaScriptEnabled: false });
  const staticPage = await noJs.newPage();
  await staticPage.goto(url);
  check("no JS: empty select shows the empty option", JSON.stringify(await sel(staticPage, "#e")), JSON.stringify({ value: "", text: "Choose" }));
  check("no JS: initial value b is selected", JSON.stringify(await sel(staticPage, "#p")), JSON.stringify({ value: "b", text: "B" }));
  await noJs.close();

  const page = await app.browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(url);
  await page.waitForSelector("#ev");
  await page.waitForTimeout(500);
  check("hydrated: empty select shows the empty option", JSON.stringify(await sel(page, "#e")), JSON.stringify({ value: "", text: "Choose" }));
  check("hydrated: initial value b is selected", JSON.stringify(await sel(page, "#p")), JSON.stringify({ value: "b", text: "B" }));

  check("text input starts with the ref value", await page.inputValue("#n"), "Ann");

  await page.selectOption("#e", "y");
  await page.waitForTimeout(300);
  check("pick y updates the text", await page.textContent("#ev"), "[y]");
  await page.selectOption("#e", "");
  await page.waitForTimeout(300);
  check("pick the empty option updates the text to empty", await page.textContent("#ev"), "[]");

  await page.selectOption("#e", "x");
  await page.waitForTimeout(300);
  await page.click("#clear");
  await page.waitForTimeout(300);
  check("program sets the ref back to empty: select shows the empty option", JSON.stringify(await sel(page, "#e")), JSON.stringify({ value: "", text: "Choose" }));

  await page.fill("#n", "Bob");
  await page.waitForTimeout(300);
  check("typing updates the text", await page.textContent("#nv"), "[Bob]");
  await page.click("#clear");
  await page.waitForTimeout(300);
  check("program sets the ref to empty: the text input is cleared", await page.inputValue("#n"), "");

  await page.click("#setc");
  await page.waitForTimeout(300);
  check("program sets the ref to c: select shows C", JSON.stringify(await sel(page, "#p")), JSON.stringify({ value: "c", text: "C" }));
  check("program sets the ref to c: text shows c", await page.textContent("#pv"), "[c]");
  check("no page errors", errors.join(" | "), "");
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  await app?.close(failed);
}
if (failed) process.exitCode = 1;
else console.log("\nAll select v-model browser checks passed.");
