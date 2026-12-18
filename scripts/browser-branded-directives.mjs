import assert from "node:assert/strict";

// Every directive the public guide documents, proved in a real build instead of read out of the compiler.
//
// The rewrite is generic: src/compiler/directives.ts turns any `rx-` attribute prefix inside an opening tag into `v-`,
// so grepping the compiler for a literal directive name proves nothing and has already sent one reader to the wrong
// conclusion. This table is the answer to "is it handled?":
//
//   rx-if / rx-else-if / rx-else   one conditional chain, every branch reached
//   rx-for                         the list patches its own items
//   rx-show                        the same node hidden and shown again
//   rx-text                        a text binding
//   rx-html                        markup replaced rather than escaped
//   rx-model                       a text input and a checkbox
//   rx-bind:disabled               a boolean property
//   rx-on:click                    the resumed handler that drives every update above
//   rx-slot:header                 a scoped slot, in parity with v-slot and #
//
// Each row is checked twice: in the server response with JavaScript disabled, and again in the browser after resume.
// A directive added to the guide without a row here is unchecked, and a row that fails names the directive.
export const brandedDirectiveFixtures = {
  "components/BtDirectiveFrame.vue": `<script setup lang="ts">
const props = defineProps<{ label: string }>()
</script>
<template><section><slot name="header" :label="props.label" /></section></template>
`,
  "pages/bt-branded-directives.vue": `<script setup lang="ts">
const phase = useState('phase', () => 0)
const open = useState('open', () => true)
const name = useState('name', () => 'Initial')
const accepted = useState('accepted', () => false)
const items = useState('items', () => [{ id: 'a', title: 'First' }])
const rich = useState('rich', () => '<strong>Original</strong>')
function advance() {
  phase.value = (phase.value + 1) % 3
  open.value = !open.value
  items.value = [{ id: 'b', title: 'Second' }, { id: 'a', title: 'First' }]
  rich.value = '<em>Updated</em>'
}
</script>
<template>
  <main>
    <button id="advance" rx-on:click="advance">Advance</button>
    <div id="branch">
      <span rx-if="phase === 0">First branch</span>
      <span rx-else-if="phase === 1">Middle branch</span>
      <span rx-else>Last branch</span>
    </div>
    <p id="visible" rx-show="open">Existing node</p>
    <ul id="items"><li rx-for="(item, index) in items" :key="item.id">{{ index }}:{{ item.title }}</li></ul>
    <p id="text" rx-text="name" />
    <div id="html" rx-html="rich" />
    <input id="name" rx-model="name" />
    <input id="accepted" type="checkbox" rx-model="accepted" />
    <p id="checked">{{ accepted ? 'accepted' : 'not accepted' }}</p>
    <button id="bound" rx-bind:disabled="!open">Bound disabled</button>
    <BtDirectiveFrame :label="name">
      <template rx-slot:header="{ label }"><h2 id="slot-label">{{ label }}</h2></template>
    </BtDirectiveFrame>
    <BtDirectiveFrame :label="name">
      <template v-slot:header="{ label }"><h2 id="vue-slot-label">{{ label }}</h2></template>
    </BtDirectiveFrame>
    <BtDirectiveFrame :label="name">
      <template #header="{ label }"><h2 id="short-slot-label">{{ label }}</h2></template>
    </BtDirectiveFrame>
  </main>
</template>
`,
};

export async function checkBrandedDirectives(app) {
  const url = `http://127.0.0.1:${app.port}/bt-branded-directives`;
  const serverOnly = await app.browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await serverOnly.newPage();
    assert.equal((await page.goto(url))?.status(), 200);
    assert.equal(await page.locator("#branch").innerText(), "First branch", "SSR rx-if");
    assert.equal(await page.locator("#visible").isVisible(), true, "SSR rx-show");
    assert.deepEqual(await page.locator("#items li").allTextContents(), ["0:First"], "SSR rx-for");
    assert.equal(await page.locator("#text").innerText(), "Initial", "SSR rx-text");
    assert.equal(await page.locator("#html > strong").innerText(), "Original", "SSR rx-html");
    assert.equal(await page.locator("#name").inputValue(), "Initial", "SSR rx-model");
    assert.equal(await page.locator("#accepted").isChecked(), false, "SSR checkbox rx-model");
    assert.equal(await page.locator("#bound").isDisabled(), false, "SSR rx-bind");
    assert.equal(await page.locator("#slot-label").innerText(), "Initial", "SSR rx-slot");
  } finally {
    await serverOnly.close();
  }

  const page = await app.browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await page.goto(url);
    const visible = await page.locator("#visible").elementHandle();
    await page.locator("#advance").click();
    await expectText(page, "#branch", "Middle branch", "rx-on and rx-else-if");
    await page.locator("#visible").waitFor({ state: "hidden", timeout: 5000 });
    assert.equal(await visible.evaluate((node) => node.isConnected), true, "rx-show does not replace its node");
    await page.locator("#items li").nth(1).waitFor({ timeout: 5000 });
    assert.deepEqual(await page.locator("#items li").allTextContents(), ["0:Second", "1:First"], "rx-for patches its own list");
    await expectText(page, "#html > em", "Updated", "rx-html updates actual markup");
    assert.equal(await page.locator("#bound").isDisabled(), true, "rx-bind patches the boolean property");
    await page.locator("#advance").click();
    await expectText(page, "#branch", "Last branch", "rx-else activates");
    await page.locator("#visible").waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await visible.evaluate((node) => node.isConnected), true, "same rx-show node is shown again");
    await page.locator("#advance").click();
    await expectText(page, "#branch", "First branch", "rx-if activates again");
    await page.locator("#name").fill("Browser input");
    await expectText(page, "#text", "Browser input", "rx-model input and rx-text patch");
    await expectText(page, "#slot-label", "Browser input", "rx-slot passes updated scoped props");
    await expectText(page, "#vue-slot-label", "Browser input", "v-slot passes updated scoped props");
    await expectText(page, "#short-slot-label", "Browser input", "#slot passes updated scoped props");
    await page.locator("#accepted").check();
    await expectText(page, "#checked", "accepted", "checkbox rx-model updates the value");
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
  console.log("[browser:bt-branded-directives] ok (11 branded directives: SSR and resume)");
}

async function expectText(page, selector, expected, label) {
  try {
    await page.waitForFunction(
      ([selectorValue, text]) => globalThis.document.querySelector(selectorValue)?.textContent?.trim() === text,
      [selector, expected],
      { timeout: 5000 },
    );
  } catch {
    const actual = await page.locator(selector).allTextContents();
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
