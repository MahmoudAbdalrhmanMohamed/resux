// Slot content that a parent rendered must survive every update that does not touch it, and must show the parent's
// current content when the prop feeding its scope changes. A child that the browser has never rendered prepares its
// supplied slots on its first render; before that fix the first render was the prop refresh, the outlet patched the
// server HTML to its fallback, and the slot node disappeared from the page.
//
// Each case below is a different way an update reaches a child with slots: a child the browser never rendered, a child
// that already resumed from a click, a plain slot with no scope, a scoped outlet inside the child's v-if, keyed and
// unkeyed lists, and a Vue island whose Resux children are documented display fallback. Against a build without the
// fix, the two never-rendered cases fail and everything else passes, which is what bounds this class: a scoped outlet
// is a block, a block is re-rendered by the child's own render, and that render had no provider on its first pass.
//
// Needs `playwright-core` (installed with --no-save in CI) and a Chrome or Chromium binary (CHROME_BIN, or
// google-chrome-stable / chromium on PATH), the same way scripts/test-browser.mjs does.
import assert from "node:assert/strict";
import { startBrowserApp } from "./browser-harness.mjs";

const fixtures = {
  "components/BtSlotRefreshChild.vue": `<script setup lang="ts">
const props = defineProps<{ name: string, tone: string }>()
const clicks = useState('clicks', () => 0)
function touch() { clicks.value++ }
</script>
<template>
  <section :data-tone="props.tone">
    <button class="child-click" @click="touch">{{ clicks }}</button>
    <slot name="body" :label="props.name"><i class="fallback">Child fallback</i></slot>
    <slot />
  </section>
</template>
`,
  "components/BtConditionalSlotChild.vue": `<script setup lang="ts">
const props = defineProps<{ name: string, tone: string }>()
const open = ref(true)
</script>
<template>
  <section :data-tone="props.tone">
    <div v-if="open"><slot name="body" :label="props.name"><i class="fallback">Conditional fallback</i></slot></div>
  </section>
</template>
`,
  "islands/vue/BtSlotScopeIsland.vue": `<script setup lang="ts">
import { ref } from 'vue'
const count = ref(0)
</script>
<template>
  <section><button id="island-count" @click="count++">{{ count }}</button><slot><i id="vue-slot-fallback">Vue fallback</i></slot></section>
</template>
`,
  "pages/bt-slot-refresh.vue": `<script setup lang="ts">
const tone = useState('tone', () => 'day')
const name = useState('name', () => 'First')
const rows = useState('rows', () => [{ id: 'a', name: 'Apple' }, { id: 'b', name: 'Berry' }])
function changeTone() { tone.value = 'night' }
function changeName() { name.value = 'Second' }
function reorder() { rows.value = [...rows.value].reverse() }
</script>
<template>
  <main>
    <button id="tone" @click="changeTone">Tone</button>
    <button id="name" @click="changeName">Name</button>
    <button id="reorder" @click="reorder">Reorder</button>
    <div id="scoped-fresh">
      <BtSlotRefreshChild :name="name" :tone="tone"><template #body="{ label }"><em>{{ label }}</em></template></BtSlotRefreshChild>
    </div>
    <div id="scoped-resumed">
      <BtSlotRefreshChild :name="name" :tone="tone"><template #body="{ label }"><em>{{ label }}</em></template></BtSlotRefreshChild>
    </div>
    <div id="plain">
      <BtSlotRefreshChild :name="name" :tone="tone"><em>{{ name }}</em></BtSlotRefreshChild>
    </div>
    <div id="conditional">
      <BtConditionalSlotChild :name="name" :tone="tone"><template #body="{ label }"><em>{{ label }}</em></template></BtConditionalSlotChild>
    </div>
    <div id="keyed">
      <BtSlotRefreshChild v-for="row in rows" :key="row.id" :name="row.name" :tone="tone"><template #body="{ label }"><em>{{ label }}</em></template></BtSlotRefreshChild>
    </div>
    <div id="unkeyed">
      <BtSlotRefreshChild v-for="row in rows" :name="row.name" :tone="tone"><template #body="{ label }"><em>{{ label }}</em></template></BtSlotRefreshChild>
    </div>
    <div id="island-host">
      <VueIsland name="BtSlotScopeIsland" trigger="interaction"><button id="island-fallback">Activate</button></VueIsland>
    </div>
  </main>
</template>
`,
};

let failed = false;
let app;
try {
  app = await startBrowserApp(fixtures, "bt-slot-refresh");
  const page = await app.browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    const url = message.location().url ?? "";
    if (message.type() === "error" && !url.includes("favicon")) errors.push(`${message.text()} (${url})`);
  });
  try {
    assert.equal((await page.goto(`http://127.0.0.1:${app.port}/bt-slot-refresh`))?.status(), 200);
    for (const [kind, selector, expected, label] of steps()) {
      try {
        if (kind === "click") await page.locator(selector).click();
        else if (kind === "settle") await page.locator(selector).waitFor({ timeout: 5000 });
        else if (kind === "text") await texts(page, selector, expected);
        else if (kind === "count") await count(page, selector, expected);
      } catch (error) {
        failed = true;
        console.error(`[browser:bt-slot-refresh] failed  ${label}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (errors.length) {
      failed = true;
      console.error(`[browser:bt-slot-refresh] failed  browser errors: ${errors.join(" | ")}`);
    }
  } finally {
    await page.close();
  }
} catch (error) {
  failed = true;
  console.error(`[browser:bt-slot-refresh] failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
} finally {
  await app?.close(failed);
}
if (failed) process.exitCode = 1;
else console.log("[browser:bt-slot-refresh] ok (fresh, resumed, plain, conditional, keyed, unkeyed, island)");

// Every case runs even when one fails, so a run against a broken build names the whole set it breaks instead of only
// the first one it meets.
function steps() {
  return [
    ["text", "#scoped-fresh em", ["First"], "server: scoped slot"],
    ["text", "#scoped-resumed em", ["First"], "server: scoped slot that will resume first"],
    ["text", "#plain em", ["First"], "server: default slot"],
    ["text", "#conditional em", ["First"], "server: scoped outlet inside the child's v-if"],
    ["text", "#keyed em", ["Apple", "Berry"], "server: keyed scoped slots"],
    ["text", "#unkeyed em", ["Apple", "Berry"], "server: unkeyed scoped slots"],
    ["text", "#island-fallback", ["Activate"], "server: island fallback"],

    // One child resumes from its own click, so its first render is an event and not the prop refresh below.
    ["click", "#scoped-resumed .child-click"],
    ["text", "#scoped-resumed .child-click", ["1"], "child resumes from its own event"],

    // An update that touches a prop the slot scope does not read: every slot keeps its node and its content.
    ["click", "#tone"],
    ["settle", '#scoped-fresh section[data-tone="night"]'],
    ["text", "#scoped-fresh em", ["First"], "scoped slot survives a prop refresh that does not change its scope"],
    ["count", "#scoped-fresh .fallback", 0, "scoped slot is not replaced by the child's fallback"],
    ["text", "#scoped-resumed em", ["First"], "resumed child keeps its slot content on a prop refresh"],
    ["text", "#scoped-resumed .child-click", ["1"], "resumed child keeps its own state on a prop refresh"],
    ["text", "#plain em", ["First"], "default slot survives a prop refresh"],
    ["text", "#conditional em", ["First"], "scoped outlet inside the child's v-if survives a prop refresh"],
    ["count", "#conditional .fallback", 0, "conditional outlet is not replaced by the child's fallback"],
    ["text", "#keyed em", ["Apple", "Berry"], "keyed slots survive a prop refresh"],
    ["text", "#unkeyed em", ["Apple", "Berry"], "unkeyed slots survive a prop refresh"],
    ["text", "#island-fallback", ["Activate"], "island fallback is untouched by a prop refresh"],

    // The prop the slot scope does read: the content follows it, in every shape.
    ["click", "#name"],
    ["text", "#scoped-fresh em", ["Second"], "scoped slot shows the parent's current content"],
    ["text", "#scoped-resumed em", ["Second"], "resumed child's slot shows the parent's current content"],
    ["text", "#plain em", ["Second"], "default slot shows the parent's current content"],
    ["text", "#conditional em", ["Second"], "conditional outlet shows the parent's current content"],

    // A list re-render, keyed and unkeyed, keeps every slot and reorders its output.
    ["click", "#reorder"],
    ["text", "#keyed em", ["Berry", "Apple"], "keyed slot output follows reordered rows"],
    ["text", "#unkeyed em", ["Berry", "Apple"], "unkeyed slot output follows reordered rows"],
    ["text", "#scoped-fresh em", ["Second"], "a list re-render leaves the slots above it alone"],

    // The island boundary: Resux children are display fallback, replaced on mount and never forwarded to Vue's slot.
    ["click", "#island-fallback"],
    ["text", "#vue-slot-fallback", ["Vue fallback"], "native Vue slot falls back to its own content"],
    ["text", "#island-fallback", [], "Resux island fallback is replaced on mount, not forwarded to Vue"],
    ["click", "#island-count"],
    ["text", "#island-count", ["1"], "Vue island remains interactive"],
  ];
}

async function texts(page, selector, expected) {
  try {
    await page.waitForFunction(([selectorValue, wanted]) => {
      const actual = [...globalThis.document.querySelectorAll(selectorValue)].map((node) => node.textContent?.trim());
      return JSON.stringify(actual) === JSON.stringify(wanted);
    }, [selector, expected], { timeout: 5000 });
  } catch {
    throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(await page.locator(selector).allTextContents())}`);
  }
}

async function count(page, selector, expected) {
  try {
    await page.waitForFunction(([selectorValue, wanted]) => globalThis.document.querySelectorAll(selectorValue).length === wanted, [selector, expected], { timeout: 5000 });
  } catch {
    throw new Error(`expected ${expected}, found ${await page.locator(selector).count()}`);
  }
}
