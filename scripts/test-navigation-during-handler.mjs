// A handler that is still running when the page under it is replaced. `await router.push(...)` does that on its own
// (the push resolves once the next page is in the document), and so does any handler that awaits something the test
// releases after navigating. Its scope then belongs to the page that just left, and a block id is only unique inside
// its scope while every page numbers its page scope the same way, so the patches the handler produces point at the
// new page's blocks. Without the guard in handleDelegatedEvent the checkout page's now-empty v-if block was written
// over the order page's root block: layout, an empty page, and nothing anywhere saying why.
//
// The await is gated from the test rather than left to network timing, so the interleaving is the one this test
// chooses: submit, navigate away while the handler is still pending, then release it.
import { startBrowserApp } from "./browser-harness.mjs";

const files = {
  "app.vue": `<template><ResuxLayout><ResuxPage /></ResuxLayout></template>`,
  "layouts/default.vue": `<template><div class="shell"><main><slot /></main></div></template>`,
  "pages/checkout.vue": `<script setup lang="ts">
const items = useGlobalState("cart", () => ["one"])
const submitting = ref(false)
async function place() {
  submitting.value = true
  await (globalThis as unknown as { __rxGate: Promise<void> }).__rxGate
  items.value = []
  submitting.value = false
}
</script>
<template>
  <div v-if="items.length">
    <form id="f" @submit.prevent="place"><button id="go" type="submit">place</button></form>
    <a id="away" href="/order/1?placed=1">order</a>
    <p id="cart">in cart</p>
  </div>
</template>`,
  "pages/order/[id].vue": `<script setup lang="ts">
const route = useRoute()
const id = String(route.params.id)
const { data } = await useAsyncData("order:" + id, () => $fetch("/api/order/" + id))
if (!data.value) throw createError({ statusCode: 404, statusMessage: "Order not found" })
</script>
<template>
  <div v-if="data"><h1 id="head">Order</h1></div>
</template>`,
  "plugins/gate.client.ts": `export default defineResuxPlugin(() => {
  const holder = globalThis as unknown as { __rxGate?: Promise<void>, __rxRelease?: () => void }
  if (typeof window !== "undefined" && !holder.__rxGate) {
    holder.__rxGate = new Promise<void>((resolve) => {
      holder.__rxRelease = resolve
    })
  }
})`,
  "server/api/order/[id].get.ts": `export default defineEventHandler((event) => ({ id: String(event.params.id) }))`,
};

let failed = false;
let app;
try {
  app = await startBrowserApp(files, "/checkout");
  const page = await app.browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error" && !(message.location().url ?? "").includes("favicon")) {
      errors.push(message.text());
    }
  });
  await page.goto(`http://127.0.0.1:${app.port}/checkout`);
  await page.waitForSelector("#go", { timeout: 15_000 });
  await page.click("#go");
  // The handler is now pending on the gate. Leave the page while it is still running.
  await page.click("#away");
  await page.waitForURL(/\/order\/1\?placed=1/, { timeout: 15_000 });
  await page.waitForSelector("#head", { timeout: 8000 });
  await page.evaluate(() => globalThis.__rxRelease?.());
  await page.waitForTimeout(500);
  const heading = await page.evaluate(() => document.querySelector("#head")?.textContent?.trim() ?? "");
  if (heading !== "Order") {
    failed = true;
    console.error(`[browser:handler-navigation] failed: expected "Order" at #head after the handler returned, got "${heading}"`);
    console.error(`[browser:handler-navigation] page: ${await page.evaluate(() => document.querySelector("[data-rx-page]")?.outerHTML ?? "no page")}`);
  } else if (errors.length) {
    failed = true;
    console.error(`[browser:handler-navigation] failed: browser errors: ${errors.join(" | ")}`);
  } else {
    console.log("[browser:handler-navigation] ok");
  }
  await page.close();
} catch (error) {
  failed = true;
  console.error(`[browser:handler-navigation] failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
} finally {
  await app?.close(failed);
}

if (failed) {
  process.exitCode = 1;
} else {
  console.log("\nA handler that was still running when its page left did not write its blocks over the next page.");
}
