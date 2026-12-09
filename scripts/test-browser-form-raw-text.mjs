// Browser test for text bindings inside raw-text elements: a textarea must carry its value as text, not as a
// wrapper span, so the form submits the value the page shows. Builds a real app and drives it in Chromium.
import { startBrowserApp } from "./browser-harness.mjs";

const files = {
  "pages/rf-form.vue": `<script setup lang="ts">
const note = ref('hello')
const suffix = ref('!')
const opts = ['a', 'b']
const missing = undefined
const empty = null
const record = { a: 1, b: [2, 3] }
function change() { note.value = 'changed' }
function closing() { note.value = '</textarea>X & <b>' }
</script>
<template>
  <main>
    <form id="f" method="post" action="/rf-echo">
      <textarea id="note" name="note">{{ note }}</textarea>
      <textarea id="pretty" name="pretty">
        {{ note }}
      </textarea>
      <textarea id="mixed" name="mixed">Note: {{ note }} and {{ suffix }}</textarea>
      <textarea id="two" name="two">{{ note }}{{ suffix }}</textarea>
      <textarea id="maybe" name="maybe">Notes: {{ missing }}</textarea>
      <textarea id="nullish" name="nullish">Notes: {{ empty }}</textarea>
      <textarea id="obj" name="obj">{{ record }}</textarea>
      <textarea id="obj-prefixed" name="obj-prefixed">a{{ record }}</textarea>
      <select id="sel" name="sel">
        <option v-for="o in opts" :key="o" :value="o">{{ o }}</option>
        <option id="opt2" v-for="o in opts" :key="'m-' + o" :value="'m-' + o">{{ o }}-{{ suffix }}</option>
      </select>
      <button id="submit" type="submit">Send</button>
    </form>
    <p id="echo">{{ note }}{{ suffix }}</p>
    <button id="change" @click="change">change</button>
    <button id="closing" @click="closing">closing</button>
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
  app = await startBrowserApp(files, "rf-form");
  const url = `http://127.0.0.1:${app.port}/rf-form`;

  const noJs = await app.browser.newContext({ javaScriptEnabled: false });
  const staticPage = await noJs.newPage();
  await staticPage.goto(url);
  check("no JS: textarea shows its value", await staticPage.inputValue("#note"), "hello");
  check("no JS: pretty-printed textarea carries no template padding", await staticPage.inputValue("#pretty"), "hello");
  check("no JS: textarea holds no wrapper markup", (await staticPage.$eval("#note", (el) => el.innerHTML)).includes("data-rx-text"), false);
  check("no JS: folded text and bindings reach the textarea as one value", await staticPage.inputValue("#mixed"), "Note: hello and !");
  check("no JS: two bindings reach the textarea as one value", await staticPage.inputValue("#two"), "hello!");
  check("no JS: a folded textarea holds no wrapper markup", (await staticPage.$eval("#mixed", (el) => el.innerHTML)).includes("data-rx-text"), false);
  check("no JS: a folded option holds no wrapper markup", (await staticPage.$eval("#opt2", (el) => el.innerHTML)).includes("data-rx-text"), false);
  check("no JS: folded option text", await staticPage.textContent("#opt2"), "a-!");
  check("no JS: an absent value folds to empty text", await staticPage.inputValue("#maybe"), "Notes: ");
  check("no JS: a null value folds to empty text", await staticPage.inputValue("#nullish"), "Notes: ");
  // The client bundle carries its own copy of the stringify rule; this is what fails if the two copies drift.
  check("no JS: the client fold matches the single-binding text", await staticPage.inputValue("#obj-prefixed"), `a${await staticPage.inputValue("#obj")}`);
  await noJs.close();

  const page = await app.browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const bodies = [];
  await page.route("**/rf-echo", (route) => {
    bodies.push(route.request().postData());
    return route.fulfill({ status: 200, contentType: "text/plain", body: "ok" });
  });
  await page.goto(url);
  await page.waitForSelector("#note");
  await page.waitForTimeout(500);

  // Submitting navigates to the intercepted action, so the page is reloaded afterwards.
  const submitted = async () => {
    bodies.length = 0;
    await page.click("#submit");
    await page.waitForTimeout(500);
    const body = new URLSearchParams(bodies.at(-1) ?? "");
    await page.goto(url);
    await page.waitForSelector("#change");
    await page.waitForTimeout(300);
    return body;
  };

  check("textarea value", await page.inputValue("#note"), "hello");
  check("pretty-printed textarea value", await page.inputValue("#pretty"), "hello");
  check("folded text and bindings value", await page.inputValue("#mixed"), "Note: hello and !");
  check("two bindings value", await page.inputValue("#two"), "hello!");
  check("folded option text", await page.textContent("#opt2"), "a-!");
  check("an absent value folds to empty text", await page.inputValue("#maybe"), "Notes: ");
  check("a null value folds to empty text", await page.inputValue("#nullish"), "Notes: ");
  check("select value", await page.inputValue("#sel"), "a");
  const first = await submitted();
  check("submitted note", first.get("note"), "hello");
  check("submitted pretty", first.get("pretty"), "hello");
  check("submitted select", first.get("sel"), "a");
  check("submitted folded textarea", first.get("mixed"), "Note: hello and !");
  check("submitted two-binding textarea", first.get("two"), "hello!");

  await page.click("#change");
  await page.waitForTimeout(300);
  check("textarea follows the model", await page.inputValue("#note"), "changed");
  check("folded textarea follows the model", await page.inputValue("#mixed"), "Note: changed and !");
  check("two-binding textarea follows the model", await page.inputValue("#two"), "changed!");
  check("text binding outside a raw-text element still updates", await page.textContent("#echo"), "changed!");
  const second = await submitted();
  check("resubmitted note", second.get("note"), "changed");
  check("resubmitted folded textarea", second.get("mixed"), "Note: changed and !");
  check("resubmitted two-binding textarea", second.get("two"), "changed!");

  await page.click("#closing");
  await page.waitForTimeout(300);
  check("a closing tag in the value round-trips", await page.inputValue("#note"), "</textarea>X & <b>");
  check("a closing tag inside a folded value round-trips", await page.inputValue("#mixed"), "Note: </textarea>X & <b> and !");
  const third = await submitted();
  check("submitted closing tag", third.get("note"), "</textarea>X & <b>");
  check("submitted closing tag in a folded value", third.get("mixed"), "Note: </textarea>X & <b> and !");

  check("no page errors", errors, []);
} catch (error) {
  failed = true;
  console.error(`FAIL ${error?.stack ?? error}`);
} finally {
  await app?.close();
}

if (failed) {
  console.error("form raw-text browser test failed");
  process.exit(1);
}
console.log("form raw-text browser test passed");
