// Browser test for text bindings inside raw-text elements: a textarea must carry its value as text, not as a
// wrapper span, so the form submits the value the page shows. Builds a real app and drives it in Chromium.
import { startBrowserApp } from "./browser-harness.mjs";

const files = {
  "pages/rf-form.vue": `<script setup lang="ts">
const note = ref('hello')
const suffix = ref('!')
const opts = ['a', 'b']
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
      <select id="sel" name="sel">
        <option v-for="o in opts" :key="o" :value="o">{{ o }}</option>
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
  check("select value", await page.inputValue("#sel"), "a");
  const first = await submitted();
  check("submitted note", first.get("note"), "hello");
  check("submitted pretty", first.get("pretty"), "hello");
  check("submitted select", first.get("sel"), "a");

  await page.click("#change");
  await page.waitForTimeout(300);
  check("textarea follows the model", await page.inputValue("#note"), "changed");
  check("text binding outside a raw-text element still updates", await page.textContent("#echo"), "changed!");
  const second = await submitted();
  check("resubmitted note", second.get("note"), "changed");

  await page.click("#closing");
  await page.waitForTimeout(300);
  check("a closing tag in the value round-trips", await page.inputValue("#note"), "</textarea>X & <b>");
  const third = await submitted();
  check("submitted closing tag", third.get("note"), "</textarea>X & <b>");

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
