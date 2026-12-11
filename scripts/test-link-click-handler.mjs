// Browser test for clicks on links that also carry a click handler, directly or on an ancestor. The runtime has to run
// the handler and still navigate on the client: the handler runs after an await, so the native navigation must be
// blocked synchronously or Chrome commits a full page load and the client navigation never happens.
//
// happy-dom cannot see this. It does not implement a link's default navigation, so a unit test that asserts the handler
// ran passes on a runtime that reloads the page. Every case here asserts a window sentinel survives the click, which is
// the only version that can fail for the right reason.
//
// Four cases: a link with its own handler, a link inside a clickable card (the common shape in real markup), a handler
// that cancels with event.preventDefault(), and a plain link as the control that never had a handler to wait for.
//
// The app is built from the packed framework, so this only sees source changes after `npm run build`.
import { startBrowserApp } from "./browser-harness.mjs";

const files = {
  "pages/link-click.vue": `<script setup lang="ts">
const cardClicks = ref(0)
function note() { window.__RESUX_HANDLER_RAN__ = "yes" }
function cardNote() { cardClicks.value += 1; window.__RESUX_CARD_RAN__ = "yes" }
function cancel(event: Event) { event.preventDefault(); window.__RESUX_CANCEL_RAN__ = "yes" }
</script>
<template>
  <main>
    <a id="with-handler" href="/link-click-second" @click="note">with handler</a>
    <div id="card" @click="cardNote"><a id="in-card" href="/link-click-second">inside a card</a></div>
    <a id="cancelling" href="/link-click-second" @click="cancel">cancels itself</a>
    <a id="plain" href="/link-click-second">plain</a>
    <span id="card-clicks">{{ cardClicks }}</span>
  </main>
</template>
`,
  "pages/zz-control.vue": `<script setup lang="ts">
const showVoid = ref(false)
function reveal() { showVoid.value = true }
</script>
<template>
  <main>
    <div id="void-host"><br v-if="showVoid" class="v-br" /></div>
    <button id="reveal" @click="reveal">reveal</button>
  </main>
</template>
`,
  "pages/link-click-second.vue": `<template>
  <main><h1 id="second">second page</h1></main>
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

// A full document load replaces the window, so a sentinel that survives means the navigation was client-side.
async function arm(page) {
  await page.goto(`http://127.0.0.1:${app.port}/link-click`);
  await page.waitForSelector("#with-handler");
  await new Promise((resolve) => setTimeout(resolve, 400));
  await page.evaluate(() => {
    window.__RESUX_CLICK_SENTINEL__ = "alive";
    delete window.__RESUX_HANDLER_RAN__;
    delete window.__RESUX_CARD_RAN__;
    delete window.__RESUX_CANCEL_RAN__;
  });
}

async function clickAndWait(page, selector, expectSecondPage) {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    await page.click(selector).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 120));
    if (expectSecondPage && page.url().endsWith("/link-click-second")) break;
    if (!expectSecondPage && attempt >= 2) break;
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
  return page.evaluate(() => ({
    sentinel: window.__RESUX_CLICK_SENTINEL__ ?? null,
    handler: window.__RESUX_HANDLER_RAN__ ?? null,
    card: window.__RESUX_CARD_RAN__ ?? null,
    cancel: window.__RESUX_CANCEL_RAN__ ?? null,
    path: location.pathname,
  }));
}

try {
  app = await startBrowserApp(files, "link-click");
  const page = await app.browser.newPage();

  await arm(page);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  const diag = await page.evaluate(() => ({
    installed: Boolean(window.__RESUX_INSTALLED__),
    payload: Boolean(window.__RESUX__),
    html: document.documentElement.outerHTML.length,
    hasResux: document.documentElement.outerHTML.includes("__RESUX__"),
    scripts: Array.from(document.querySelectorAll("script")).map((s) => (s.getAttribute("src") || "inline").slice(0, 60)),
  }));
  console.log("DIAG", JSON.stringify(diag));
  await page.goto(`http://127.0.0.1:${app.port}/zz-control`);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  console.log("DIAG-CONTROL", JSON.stringify(await page.evaluate(() => ({
    installed: Boolean(window.__RESUX_INSTALLED__),
    payload: Boolean(window.__RESUX__),
  }))));
  const withHandler = await clickAndWait(page, "#with-handler", true);
  check("a link with its own handler stays client-side", withHandler.sentinel, "alive");
  check("its handler ran", withHandler.handler, "yes");
  check("it reached the second page", withHandler.path, "/link-click-second");

  await arm(page);
  const inCard = await clickAndWait(page, "#in-card", true);
  check("a link inside a clickable card stays client-side", inCard.sentinel, "alive");
  check("the card handler ran", inCard.card, "yes");
  check("it reached the second page", inCard.path, "/link-click-second");

  await arm(page);
  const cancelled = await clickAndWait(page, "#cancelling", false);
  check("a handler that cancels keeps the client-side page", cancelled.sentinel, "alive");
  check("the cancelling handler completed", cancelled.cancel, "yes");
  check("a cancelled link does not navigate", cancelled.path, "/link-click");

  await arm(page);
  const plain = await clickAndWait(page, "#plain", true);
  check("a plain link stays client-side", plain.sentinel, "alive");
  check("it reached the second page", plain.path, "/link-click-second");
} catch (error) {
  failed = true;
  console.error(`FAIL harness: ${error?.message ?? error}`);
} finally {
  await app?.close();
  process.exit(failed ? 1 : 0);
}
