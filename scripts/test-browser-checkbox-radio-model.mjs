// Browser test for v-model on checkboxes and radios: an array model with checkboxes, a boolean checkbox, a radio
// group, :value bindings, and a programmatic change. Builds a real app and drives it in Chromium.
import { startBrowserApp } from "./browser-harness.mjs";

const files = {
  "pages/bt-check.vue": `<script setup lang="ts">
const tags = ref(['b'])
const agree = ref(false)
const color = ref('green')
const nums = ref([2])
const opts = [1, 2, 3]
function reset() { tags.value = []; color.value = 'red'; nums.value = [3] }
</script>
<template>
  <main>
    <input id="ta" type="checkbox" value="a" v-model="tags" />
    <input id="tb" type="checkbox" value="b" v-model="tags" />
    <input id="tc" type="checkbox" value="c" v-model="tags" />
    <p id="tags">[{{ tags.join(',') }}]</p>
    <input id="agree" type="checkbox" v-model="agree" />
    <p id="agreev">[{{ agree }}]</p>
    <input id="r1" type="radio" name="c" value="red" v-model="color" />
    <input id="r2" type="radio" name="c" value="green" v-model="color" />
    <input id="r3" type="radio" name="c" value="blue" v-model="color" />
    <p id="color">[{{ color }}]</p>
    <label v-for="n in opts" :key="n"><input class="num" type="checkbox" :value="n" v-model="nums" />{{ n }}</label>
    <p id="nums">[{{ nums.join(',') }}]</p>
    <button id="reset" @click="reset">reset</button>
  </main>
</template>
`,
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
  app = await startBrowserApp(files, "bt-check");
  const url = `http://127.0.0.1:${app.port}/bt-check`;
  const checked = (page, sel) => page.$$eval(sel, (els) => els.map((e) => e.checked));
  const values = (page, sel) => page.$$eval(sel, (els) => els.map((e) => e.value));

  const noJs = await app.browser.newContext({ javaScriptEnabled: false });
  const staticPage = await noJs.newPage();
  await staticPage.goto(url);
  check("no JS: array checkboxes", await checked(staticPage, "#ta, #tb, #tc"), [false, true, false]);
  check("no JS: radio group", await checked(staticPage, "#r1, #r2, #r3"), [false, true, false]);
  check("no JS: radios keep their own values", await values(staticPage, "#r1, #r2, #r3"), ["red", "green", "blue"]);
  check("no JS: :value checkboxes", await checked(staticPage, ".num"), [false, true, false]);
  await noJs.close();

  const page = await app.browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(url);
  await page.waitForSelector("#tags");
  await page.waitForTimeout(500);
  const text = (id) => page.textContent(id);
  const settle = () => page.waitForTimeout(300);

  await page.check("#ta"); await settle();
  check("check a adds it", await text("#tags"), "[b,a]");
  await page.uncheck("#tb"); await settle();
  check("uncheck b removes it", await text("#tags"), "[a]");
  await page.check("#tc"); await settle();
  check("check c adds it", await text("#tags"), "[a,c]");

  await page.check("#agree"); await settle();
  check("boolean checkbox true", await text("#agreev"), "[true]");
  await page.uncheck("#agree"); await settle();
  check("boolean checkbox false", await text("#agreev"), "[false]");

  await page.check("#r3"); await settle();
  check("radio picks blue", await text("#color"), "[blue]");
  check("radio checked state", await checked(page, "#r1, #r2, #r3"), [false, false, true]);
  check("radios keep their own values", await values(page, "#r1, #r2, #r3"), ["red", "green", "blue"]);

  await page.check(".num >> nth=0"); await settle();
  check(":value number checkbox adds a number", await text("#nums"), "[2,1]");

  await page.click("#reset"); await settle();
  check("program sets the array: boxes follow", await checked(page, "#ta, #tb, #tc"), [false, false, false]);
  check("program sets the radio: red checked", await checked(page, "#r1, #r2, #r3"), [true, false, false]);
  check("program sets the :value array", await checked(page, ".num"), [false, false, true]);
  check("no page errors", errors.join(" | "), "");
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  await app?.close(failed);
}
if (failed) process.exitCode = 1;
else console.log("\nAll checkbox and radio v-model browser checks passed.");
