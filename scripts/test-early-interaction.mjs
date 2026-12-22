// Proves that an interaction on a deferred island is not lost before the runtime arrives.
//
// A visible island far below the fold arms no interaction listener: it waits for the IntersectionObserver. A keyboard
// user who reaches its button first (Tab, then Enter) used to spend the key press on markup nothing was watching. The
// runtime now captures keydown, focusin and pointerdown on a deferred target whose trigger is not "interaction" and
// replays the interaction once the target has mounted.
//
// The check also measures what that costs: the bytes and the time from the first focus inside the island to the handler,
// on a page that would otherwise fetch no runtime at all. On the base commit the island still mounts and still fetches
// its chunks - focusing the button scrolls it into view, which starts the visible trigger - so the only thing that
// separates red from green here is whether the press survives.
//
//   node scripts/test-early-interaction.mjs
//
// Needs a build (`npm run build`), playwright-core and Chrome.
import { startBrowserApp } from "./browser-harness.mjs";

const files = {
  "islands/vue/EarlyIsland.vue": `<script setup lang="ts">
import { ref } from "vue";
const count = ref(0);
function onClick() {
  count.value++;
  (window as any).__earlyClicked = count.value;
}
</script>
<template>
  <div class="early-island"><button id="early" type="button" @click="onClick">early {{ count }}</button></div>
</template>
`,
  "pages/early.vue": `<template>
  <main>
    <h1>Early interaction</h1>
    <p id="top">Scroll target at the top of the page.</p>
    <div style="height: 2400px"></div>
    <VueIsland name="EarlyIsland" trigger="visible" />
    <div style="height: 400px"></div>
    <a href="#top">back</a>
  </main>
</template>
`,
};

const app = await startBrowserApp(files, "early", { template: "minimal", projectName: "early-app" });
const failures = [];
const check = (name, ok, detail) => {
  if (!ok) failures.push(`${name}: ${detail}`);
};
try {
  const context = await app.browser.newContext();
  const page = await context.newPage();
  const scripts = [];
  page.on("response", (response) => {
    if (response.request().resourceType() === "script") scripts.push({ url: new URL(response.url()).pathname, body: response.body() });
  });
  // The gap between "the mount started" and "the island is mounted" is a few milliseconds on a fast machine, and a
  // press that lands after the mount is a press nothing had to rescue: this check passed on the base commit once the
  // sandbox got quick enough. Delay the island's chunks so the press always lands inside the gap, and assert that it
  // did, so a green run cannot mean "the race was missed".
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "script") {
      await route.continue();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.continue();
  });
  await page.goto(`http://127.0.0.1:${app.port}/early`, { waitUntil: "load" });

  const before = await page.evaluate(() => ({
    clicked: window.__earlyClicked ?? null,
    inView: (() => {
      const button = document.querySelector("#early");
      const box = button.getBoundingClientRect();
      return box.top < window.innerHeight && box.bottom > 0;
    })(),
  }));
  check("the island starts below the fold", before.inView === false, "the island was on screen, so the visible trigger would have fired");

  // Record the timers the page arms, so the ceiling can be shown cleared rather than assumed: a five second timer left
  // armed after the load wins holds a closure for no reason, and nothing in the page shows it.
  await page.evaluate(() => {
    window.__timers = { created: [], cleared: [] };
    const setTimeoutOriginal = window.setTimeout.bind(window);
    const clearTimeoutOriginal = window.clearTimeout.bind(window);
    window.setTimeout = (callback, delay, ...rest) => {
      const id = setTimeoutOriginal(callback, delay, ...rest);
      window.__timers.created.push({ id, delay });
      return id;
    };
    window.clearTimeout = (id) => {
      window.__timers.cleared.push(id);
      return clearTimeoutOriginal(id);
    };
  });

  const scriptsBefore = scripts.length;
  const started = Date.now();
  // Tab to the island's button and press Enter, before anything has scrolled or fetched the runtime.
  await page.evaluate(() => {
    const button = document.querySelector("#early");
    button.focus();
  });
  await page.waitForFunction(
    () => document.querySelector("[data-rx-vue-island]")?.getAttribute("data-rx-vue-status") === "loading",
    null,
    { timeout: 10000 },
  ).catch(() => {});
  const statusAtPress = await page.evaluate(() => document.querySelector("[data-rx-vue-island]")?.getAttribute("data-rx-vue-status") ?? "");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__earlyClicked !== undefined, null, { timeout: 10000 }).catch(() => {});
  const elapsed = Date.now() - started;
  const after = await page.evaluate(() => ({
    clicked: window.__earlyClicked ?? null,
    label: document.querySelector("#early")?.textContent ?? "",
  }));
  const ceiling = await page.evaluate(() => {
    const armed = window.__timers.created.filter((timer) => timer.delay === 5000);
    return {
      armed: armed.length,
      cleared: armed.filter((timer) => window.__timers.cleared.includes(timer.id)).length,
    };
  });
  const fetched = (await Promise.all(scripts.slice(scriptsBefore).map(async (entry) => ({ url: entry.url, bytes: (await entry.body).length }))))
    .reduce((total, entry) => ({ bytes: total.bytes + entry.bytes, files: total.files + 1 }), { bytes: 0, files: 0 });
  await context.close();

  check("the press landed before the island mounted", statusAtPress === "loading", `island status at the press was "${statusAtPress}", so the race was missed and this run proves nothing`);
  check("the ceiling timer is cleared when the load wins", ceiling.armed === 1 && ceiling.cleared === 1, `${ceiling.armed} five-second timer(s) armed, ${ceiling.cleared} cleared`);
  check("the key press reaches the island handler", after.clicked !== null, `__earlyClicked is ${after.clicked}`);
  check("the island re-rendered after the press", /early 1/.test(after.label), `button label is "${after.label}"`);

  // Scenario 2: the island's chunk request never settles. The mount wait has a ceiling, and when it expires the early
  // listeners have to be gone: losing the press is acceptable, silently eating every later key press inside that markup
  // is not.
  const hangContext = await app.browser.newContext();
  const hangPage = await hangContext.newPage();
  await hangPage.route("**/*", async (route) => {
    if (route.request().resourceType() !== "script") {
      await route.continue();
      return;
    }
    // Deliberately never continued: the request hangs, so the mount never finishes.
  });
  await hangPage.goto(`http://127.0.0.1:${app.port}/early`, { waitUntil: "load" });
  await hangPage.evaluate(() => document.querySelector("#early").focus());
  await hangPage.keyboard.press("Enter");
  await hangPage.waitForTimeout(6500);
  await hangPage.evaluate(() => {
    window.__docKey = 0;
    // Bubble phase on purpose: a capture listener on the document runs before the island's own, so it would see the
    // press even while the island is swallowing it.
    document.addEventListener("keydown", () => {
      window.__docKey++;
    });
  });
  await hangPage.keyboard.press("a");
  await hangPage.waitForTimeout(300);
  const afterHang = await hangPage.evaluate(() => ({
    docKey: window.__docKey,
    clicked: window.__earlyClicked ?? null,
    status: document.querySelector("[data-rx-vue-island]")?.getAttribute("data-rx-vue-status") ?? "",
  }));
  await hangContext.close();
  check(
    "after the ceiling a document keydown sees the press again",
    afterHang.docKey > 0,
    `the document saw ${afterHang.docKey} keydown(s) with the island at "${afterHang.status}": the early listeners are still armed and swallowing them`,
  );

  console.log(`\nearly interaction: focus + Enter on a deferred island below the fold\n`);
  console.log(`handler fired        ${after.clicked !== null ? "yes" : "no"} (counter ${after.clicked ?? "-"})`);
  console.log(`island status at press ${statusAtPress || "-"}`);
  console.log(`scripts fetched      ${scripts.map((entry) => entry.url).join(" ")}`);
  console.log(`hung mount           status "${afterHang.status}", document saw ${afterHang.docKey} keydown(s), press replayed ${afterHang.clicked !== null ? "yes" : "no"}`);
  console.log(`ceiling timer        ${ceiling.armed} armed, ${ceiling.cleared} cleared`);
  console.log(`focus -> handler     ${elapsed} ms`);
  console.log(`fetched on the first focus inside the island: ${fetched.files} script file(s), ${fetched.bytes} B`);
  if (failures.length > 0) {
    console.error(`\n${failures.length} failure(s):`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
  }
} finally {
  await app.close();
}
