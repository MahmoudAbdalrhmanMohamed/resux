// Proves the three boot modes the lifecycle page documents, on a real built app in a browser.
//
// One page per case, scaffolded from the packed framework and built by its CLI: no client work (`none`), a resumable
// event (`interaction`), and every documented `eager` trigger that can be built in a small app. The document's markers
// say which mode it declared; the network says which mode the browser applied. Both are asserted, so a change to
// either side that contradicts the docs fails here.
//
//   node scripts/test-boot-modes.mjs          # report and check
//   node scripts/test-boot-modes.mjs --json
//
// Needs a build (`npm run build`), playwright-core and Chrome, like the other browser checks. The two builds here take
// about 44 s cold and 27 s warm on a 2-vCPU sandbox with Node 22.24, so nothing in this file puts a clock on them; the
// harness waits for the server for 60 s after the build returns, and the CI job's own timeout is the backstop.
import { gzipSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { startBrowserApp } from "./browser-harness.mjs";

const json = process.argv.includes("--json");
const island = `<script setup lang="ts">
import { ref } from "vue";
defineProps<{ label: string }>();
const count = ref(0);
</script>
<template>
  <div class="mode-island"><span>{{ label }}</span><button type="button" @click="count++">Island count: {{ count }}</button></div>
</template>
`;

const manyEvents = (() => {
  const refs = Array.from({ length: 33 }, (_, index) => `const count${index} = ref(0)`).join("\n");
  const handlers = Array.from({ length: 33 }, (_, index) => `function e${index}() { count${index}.value++ }`).join("\n");
  const buttons = Array.from({ length: 33 }, (_, index) => `    <button id="e${index}" @ev${index}="e${index}">e${index}: {{ count${index} }}</button>`).join("\n");
  return `<script setup lang="ts">\n${refs}\n${handlers}\n</script>\n<template>\n  <main>\n    <h1>33 event types</h1>\n${buttons}\n  </main>\n</template>\n`;
})();

const thirtyTwoEvents = (() => {
  const names = ["click","input","change","submit","focus","blur","keydown","keyup","pointerdown","pointerup","mousedown","mouseup","mouseover","mouseout","scroll","wheel","touchstart","touchend","dragstart","drop","copy","paste","cut","contextmenu","dblclick","auxclick","select","reset","invalid","toggle","beforeinput","animationend"];
  const refs = names.map((_, index) => `const c${index} = ref(0)`).join("\n");
  const handlers = names.map((_, index) => `function h${index}() { c${index}.value++ }`).join("\n");
  const buttons = names.map((name, index) => `    <button id="b${index}" @${name}="h${index}">${index}</button>`).join("\n");
  return `<script setup lang="ts">\n${refs}\n${handlers}\n</script>\n<template>\n  <main>\n    <h1>32 event types</h1>\n${buttons}\n  </main>\n</template>\n`;
})();

const longEvent = "custom-event-with-a-very-long-name-that-goes-past-the-sixty-four-character-bound";

const files = {
  "islands/vue/ModeIsland.vue": island,
  "middleware/mode-client.client.ts": `export default defineResuxRouteMiddleware(() => {});\n`,
  "pages/m-none.vue": `<template>\n  <main><h1>Static page</h1><p>No client work.</p><a id="go" href="/m-nav-target">target</a></main>\n</template>\n`,
  "pages/m-mounted.vue": `<script setup lang="ts">\nconst count = ref(0);\nfunction increment() { count.value++; }\nonMounted(() => { (window as any).__mounted = true; });\n</script>\n<template>\n  <main><h1>mounted</h1><button id="b" @click="increment">{{ count }}</button></main>\n</template>\n`,
  "pages/m-resume-at-load.vue": `<script setup lang="ts">\ndefinePageMeta({ resumeAtLoad: true });\nconst count = ref(0);\nfunction increment() { count.value++; }\nonMounted(() => { (window as any).__mounted = true; });\n</script>\n<template>\n  <main><h1>resume at load</h1><button id="b" @click="increment">{{ count }}</button></main>\n</template>\n`,
  "pages/m-nav-home.vue": `<script setup lang="ts">\nconst count = ref(0);\nfunction increment() { count.value++; }\n</script>\n<template>\n  <main><h1>Nav home</h1><button id="inc" @click="increment">{{ count }}</button><a id="go" href="/m-nav-target">target</a></main>\n</template>\n`,
  "pages/m-nav-target.vue": `<template>\n  <main><h1>Target</h1><p>arrived</p></main>\n</template>\n`,
  "pages/m-interaction.vue": `<script setup lang="ts">\nconst count = ref(0);\nfunction increment() { count.value++; }\n</script>\n<template>\n  <main><h1>Interaction</h1><button id="inc" @click="increment">Count: {{ count }}</button></main>\n</template>\n`,
  "pages/m-eager-island.vue": `<template>\n  <main><h1>Immediate island</h1><VueIsland name="ModeIsland" :props="{ label: 'eager' }" /></main>\n</template>\n`,
  "pages/m-eager-teleport.vue": `<template>\n  <main><h1>Teleport</h1><Teleport to="body"><div id="teleported">Teleported</div></Teleport></main>\n</template>\n`,
  "pages/m-many-events.vue": manyEvents,
  "pages/m-32-events.vue": thirtyTwoEvents,
  "pages/m-native-image.vue": `<template>\n  <main><h1>Native lazy image</h1><ResuxImg src="/pic.svg" alt="a" loading="lazy" /></main>\n</template>\n`,
  "pages/m-runtime-image.vue": `<template>\n  <main><h1>Runtime lazy image</h1><ResuxImg src="/pic.svg" alt="a" loading="lazy" placeholder="blur" root-margin="200px 0px" /></main>\n</template>\n`,
  // The image is 3,000 px down, so it is not on screen at load: this is the page shape the deferral exists for. On
  // the page above, the runtime still arrives at load, because that picture is about to be seen as the page paints.
  "pages/m-runtime-image-below.vue": `<template>\n  <main><h1>Runtime lazy image below the fold</h1><div style="height:3000px"></div><ResuxImg src="/pic.svg" alt="a" loading="lazy" placeholder="blur" root-margin="200px 0px" /></main>\n</template>`,
  "pages/m-long-event.vue": `<script setup lang="ts">\nconst count = ref(0);\nfunction bump() { count.value++; }\n</script>\n<template>\n  <main><h1>Long event name</h1><button id="long" @${longEvent}="bump">long: {{ count }}</button></main>\n</template>\n`,
  "pages/m-client-middleware.vue": `<script setup lang="ts">\ndefinePageMeta({ middleware: "mode-client" });\n</script>\n<template>\n  <main><h1>Client middleware</h1><p>No other client work.</p></main>\n</template>\n`,
  "pages/m-visible-island.vue": `<template>\n  <main><h1>Visible island</h1><VueIsland name="ModeIsland" trigger="visible" :props="{ label: 'visible' }" /></main>\n</template>\n`,
  "pages/m-interaction-island.vue": `<template>\n  <main><h1>Interaction island</h1><VueIsland name="ModeIsland" trigger="interaction" :props="{ label: 'click' }"><span>fallback</span></VueIsland></main>\n</template>\n`,
};

// A client plugin is app-wide: it must make every page eager, including one with no client work at all.
const pluginFiles = {
  ...files,
  "plugins/mode.client.ts": `export default defineResuxPlugin(() => {});\n`,
};

const app = await startBrowserApp(files, "m-none", { template: "minimal", projectName: "boot-modes" });
const failures = [];
const rows = [];
const check = (name, ok, detail) => {
  if (!ok) failures.push(`${name}: ${detail}`);
};

/** What a served document declares. Read from the HTML itself, never assumed. */
function declaredFromHtml(html) {
  return {
    payload: /id="__rx_payload"/.test(html),
    bootData: /id="__rxb"/.test(html),
    runtimeScript: /<script[^>]+src="[^"]*runtime-client[^"]*"/.test(html),
    inlineModule: (html.match(/<script type="module"[^>]*>([\s\S]*?)<\/script>/) ?? [])[1]?.length ?? 0,
    scriptTags: (html.match(/<script\b/g) ?? []).length,
  };
}

/** What the document declares, and what the browser actually fetched. */
async function measure(path, clickSelector) {
  const html = await (await fetch(`http://127.0.0.1:${app.port}${path}`)).text();
  const declared = declaredFromHtml(html);
  const context = await app.browser.newContext();
  const page = await context.newPage();
  const scripts = [];
  page.on("response", (response) => {
    if (response.request().resourceType() === "script") scripts.push(new URL(response.url()).pathname);
  });
  await page.goto(`http://127.0.0.1:${app.port}${path}`, { waitUntil: "load" });
  await page.waitForTimeout(400);
  const atLoad = [...scripts];
  let interacted = null;
  if (clickSelector && (await page.locator(clickSelector).count())) {
    const before = await page.locator(clickSelector).innerText();
    await page.locator(clickSelector).click();
    await page.waitForTimeout(700);
    const after = await page.locator(clickSelector).innerText();
    interacted = { before, after, changed: before !== after, fetched: scripts.slice(atLoad.length) };
  }
  const teleported = await page.evaluate(() => Boolean(document.querySelector("#teleported")));
  await context.close();
  return { path, declared, atLoad, interacted, teleported };
}

/** A page whose client work is a lazy managed image: nothing at load, the runtime when the picture is scrolled to. */
async function measureLazyImage(path, options = {}) {
  const html = await (await fetch(`http://127.0.0.1:${app.port}${path}`)).text();
  const declared = declaredFromHtml(html);
  const context = await app.browser.newContext();
  if (options.withoutObserver) {
    // Removed before any page script runs, the way an old browser would simply not have it.
    await context.addInitScript(() => { delete window.IntersectionObserver; });
  }
  const page = await context.newPage();
  const scripts = [];
  const bytes = [];
  page.on("response", (response) => {
    if (response.request().resourceType() !== "script") return;
    scripts.push(new URL(response.url()).pathname);
    // The bytes the browser actually downloaded, not the file size on disk: this is the number a page pays.
    const length = Number(response.headers()["content-length"] ?? 0);
    bytes.push(Number.isFinite(length) ? length : 0);
  });
  const sum = (list) => list.reduce((total, value) => total + value, 0);
  await page.goto(`http://127.0.0.1:${app.port}${path}`, { waitUntil: "load" });
  await page.waitForTimeout(400);
  const atLoad = [...scripts];
  const atLoadBytes = sum(bytes);
  const readyBefore = await page.evaluate(() => Boolean(document.querySelector('[data-rx-lazy-ready="true"]')));
  if (!readyBefore) {
    await page.evaluate(() => {
      const image = document.querySelector("[data-rx-lazy-image], img");
      if (image) image.scrollIntoView({ block: "center" });
    });
    await page.waitForTimeout(1200);
  }
  const onView = scripts.slice(atLoad.length);
  const onViewBytes = sum(bytes) - atLoadBytes;
  const ready = await page.evaluate(() => Boolean(document.querySelector('[data-rx-lazy-ready="true"]')));
  await context.close();
  return { path, declared, atLoad, atLoadBytes, onView, onViewBytes, ready };
}

const hasRuntimeChunk = (list) => list.some((url) => url.includes("/chunks/runtime-client"));
const handlerModules = (list) => list.filter((url) => url.includes("/runtime/handlers/"));

// Everything below runs against the app and its browser. A throw in any of it has to close both, or the job
// hangs until its own timeout instead of failing.
try {
  // 1. none: nothing at all.
  const none = await measure("/m-none");
  rows.push(none);
  check("none payload", !none.declared.payload, "the document carried a payload block");
  check("none boot", !none.declared.bootData, "the document carried a resume bootstrap");
  check("none script tags", none.declared.scriptTags === 0, `${none.declared.scriptTags} script tags`);
  check("none requests", none.atLoad.length === 0, `${none.atLoad.length} script requests at load`);

  // 2. interaction: payload and inline bootstrap at load, runtime on the first interaction.
  const interaction = await measure("/m-interaction", "#inc");
  rows.push(interaction);
  check("interaction payload", interaction.declared.payload, "no payload block");
  check("interaction boot", interaction.declared.bootData, "no resume bootstrap");
  check("interaction runtime script", !interaction.declared.runtimeScript, "the document loaded the runtime eagerly");
  check("interaction inline", interaction.declared.inlineModule > 0, "no inline bootstrap");
  check("interaction load", interaction.atLoad.length === 0, `${interaction.atLoad.length} script requests at load`);
  check("interaction click", Boolean(interaction.interacted?.changed), "the counter did not update");
  check("interaction runtime on click", hasRuntimeChunk(interaction.interacted?.fetched ?? []), "the runtime did not arrive on the first interaction");
  check("interaction one handler", handlerModules(interaction.interacted?.fetched ?? []).length === 1, "more than the clicked page's handler module was fetched");

  // 2b. A real page at the event-name bound (32 distinct types) stays interaction and carries far less than the
  //     synthetic worst-case budget in runtime-size-budget.json (10,657 B raw / 4,837 B gzip). Measured at main cb8472d:
  //     5,960 B inline script + 400 B of event data = 6,360 B raw, 2,330 B gzip. The cap here is that figure plus 25%.
  const atBound = await measure("/m-32-events");
  rows.push(atBound);
  check("32 event types declaration", atBound.declared.bootData && !atBound.declared.runtimeScript, "a page at the bound is not declared interaction");
  // The row above reads the document; this one reads the network. Without it, a bootstrap that loaded the runtime at
  // load on an interaction page would still pass this row - the audit's mutation did exactly that and only four other
  // rows caught it.
  check("32 event types load", atBound.atLoad.length === 0, `${atBound.atLoad.length} script requests at load on a page at the bound`);
  const boundHtml = await (await fetch(`http://127.0.0.1:${app.port}/m-32-events`)).text();
  const boundInline = (boundHtml.match(/<script type="module"[^>]*>([\s\S]*?)<\/script>/) ?? [])[1] ?? "";
  const boundBoot = (boundHtml.match(/<script[^>]*id="__rxb"[^>]*>([\s\S]*?)<\/script>/) ?? [])[1] ?? "";
  const boundBytes = Buffer.byteLength(boundInline) + Buffer.byteLength(boundBoot);
  // The bound was the 6,360 B measured at cb8472d plus 25%. The lazy-media deferral adds 1,063 B to the same bootstrap,
  // so the bound moves with it to 8,800 B (8,389 B measured): still far below the synthetic worst case in
  // runtime-size-budget.json, and the point of the row - a real page at the event bound stays small - is unchanged.
  check("32 event types bytes", boundBytes < 8800, `${boundBytes} B of inline script and event data at the bound`);
  // The docs quote this page's total, and they quoted it as arithmetic (5,960 + 400 raw, 2,083 + 247 gzip) until
  // 31 Dec 2026, when both halves had moved. Recorded here from the page itself, so check:docs-numbers can assert the
  // sentence against a measurement rather than a sum: the raw total is the inline module plus the JSON data block, and
  // the gzip is those same bytes through gzip, which is what the sentence means by "in total".
  const boundRecordUrl = new URL("./lib/event-bound-figures.json", import.meta.url);
  const boundRecord = {
    measuredAt: new Date().toISOString().slice(0, 10),
    command: "npm run test:modes",
    page: "the boot-mode check's /m-32-events page, 32 distinct event types on one page, loaded cold",
    inlineRawBytes: boundBytes,
    inlineGzipBytes: gzipSync(Buffer.from(boundInline + boundBoot)).length,
  };
  const previousBoundRecord = (() => {
    try {
      return JSON.parse(readFileSync(boundRecordUrl, "utf8"));
    } catch {
      return null;
    }
  })();
  // The record carries a note saying when and against which Vue it was taken. Re-writing the figures must not
  // drop that note, or the record silently loses the only account of what its numbers were measured on.
  if (typeof previousBoundRecord?.note === "string") boundRecord.note = previousBoundRecord.note;
  if (!previousBoundRecord || previousBoundRecord.inlineRawBytes !== boundRecord.inlineRawBytes
    || previousBoundRecord.inlineGzipBytes !== boundRecord.inlineGzipBytes) {
    writeFileSync(boundRecordUrl, `${JSON.stringify(boundRecord, null, 2)}\n`);
    console.log(`[browser] scripts/lib/event-bound-figures.json now records ${boundRecord.inlineRawBytes} / ${boundRecord.inlineGzipBytes} B (raw / gzip) for the page at the event bound.`);
  }

  // 2c. The README's image promise: a plain ResuxImg with native lazy pulls no script. An image that needs a placeholder,
  //     a fallback or a custom root margin needs the runtime, but not with the document - it is deferred by definition, so
  //     the bootstrap watches it and loads the runtime when the picture is about to be seen. This row used to assert the
  //     opposite (the runtime and the media chunk at load), which is the behaviour the deferral replaces.
  const nativeImage = await measure("/m-native-image");
  rows.push(nativeImage);
  check("native lazy image script tags", nativeImage.declared.scriptTags === 0, `${nativeImage.declared.scriptTags} script tags`);
  check("native lazy image requests", nativeImage.atLoad.length === 0, `${nativeImage.atLoad.length} script requests at load`);
  // An image on screen when the page paints is about to be seen, so the runtime arrives at load: the deferral never
  // delays a picture the reader is already looking at.
  const runtimeImage = await measureLazyImage("/m-runtime-image");
  rows.push(runtimeImage);
  check("runtime lazy image declaration", !runtimeImage.declared.runtimeScript, "the document loaded the runtime eagerly");
  check("runtime lazy image in view", runtimeImage.atLoad.some((url) => url.includes("/chunks/runtime-client")), "an on-screen lazy image did not pull the runtime");
  check("runtime lazy image swapped", runtimeImage.ready, "the image was never marked ready, so the swap never happened");
  // Below the fold: the document carries the bootstrap and nothing else, and the runtime arrives when the picture is
  // about to be seen. These are the rows that fail if the deferral is reverted.
  const below = await measureLazyImage("/m-runtime-image-below");
  rows.push(below);
  check("below-fold lazy image declaration", !below.declared.runtimeScript, "the document loaded the runtime eagerly");
  check("below-fold lazy image load", below.atLoad.length === 0, `${below.atLoad.length} script requests at load`);
  // The number this change is for: no script bytes at all before the picture is about to be seen, then the runtime and
  // the media chunk arrive together when it is.
  check("below-fold lazy image bytes", below.atLoadBytes === 0, `${below.atLoadBytes} B of script at load`);
  // The bytes here are what the browser downloaded, so they are the compressed ones the server sent (content-length),
  // not the file sizes on disk: the runtime chunk is 189,937 B raw and 51,406 B brotli. 60,491 B measured on this build.
  check("below-fold lazy image bytes on view", below.onViewBytes > 50000, `${below.onViewBytes} B of script arrived when the image came into view`);
  check("below-fold lazy image bootstrap", below.declared.bootData, "the document carried no resume bootstrap to watch the image");
  check("below-fold lazy image on view", below.onView.some((url) => url.includes("/chunks/runtime-client")), "the runtime did not arrive when the image came into view");
  check("below-fold lazy image media chunk", below.onView.some((url) => url.includes("/chunks/media-")), "the media chunk did not arrive when the image came into view");
  check("below-fold lazy image swapped", below.ready, "the image was never marked ready, so the swap never happened");
  // The deferral must never be able to leave an image unloaded. With no IntersectionObserver the bootstrap has to load
  // the runtime at once, which is the eager behaviour this change replaces: a runtime loaded early costs bytes, an image
  // that never loads is a hole in the page.
  const noObserver = await measureLazyImage("/m-runtime-image-below", { withoutObserver: true });
  rows.push(noObserver);
  check("lazy image without observer runtime", noObserver.atLoad.some((url) => url.includes("/chunks/runtime-client")), "the runtime did not load at load without IntersectionObserver");
  check("lazy image without observer media", noObserver.atLoad.some((url) => url.includes("/chunks/media-")), "the media chunk did not load at load without IntersectionObserver");
  check("lazy image without observer swapped", noObserver.ready, "the image was never marked ready without IntersectionObserver");

  // 3. eager: the runtime at load. Each documented trigger gets its own page.
  for (const [path, label] of [
    ["/m-eager-island", "immediate island"],
    ["/m-eager-teleport", "managed teleport"],
    ["/m-client-middleware", "client middleware"],
    ["/m-many-events", "33 event types"],
    ["/m-long-event", `${longEvent.length}-character event name`],
  ]) {
    const page = await measure(path);
    rows.push(page);
    check(`eager ${label} declaration`, page.declared.runtimeScript, "no runtime script tag");
    check(`eager ${label} boot`, !page.declared.bootData, "an eager page carried a resume bootstrap");
    check(`eager ${label} load`, hasRuntimeChunk(page.atLoad), "the runtime did not load at load");
  }
  const teleport = rows.find((row) => row.path === "/m-eager-teleport");
  check("teleport moved", teleport.teleported, "the teleported node was not placed in body");

  // 4. A visible island is declared interaction, but its trigger fires at load when its container is on screen: the
  //    islands guide says "as soon as the loader sees the container", and the lifecycle page's interaction row must not
  //    promise the runtime only on an interaction. Pinned here so neither side drifts.
  const visible = await measure("/m-visible-island", ".mode-island button");
  rows.push(visible);
  check("visible island declaration", visible.declared.bootData && !visible.declared.runtimeScript, "not declared interaction");
  check("visible island loads at load", hasRuntimeChunk(visible.atLoad), "the runtime did not arrive at load for a visible island");
  check("visible island interactive", Boolean(visible.interacted?.changed), "the island did not respond");

  // 5. An interaction-trigger island loads nothing until the container is touched.
  const clickIsland = await measure("/m-interaction-island", "[data-rx-vue-island]");
  rows.push(clickIsland);
  check("interaction island declaration", clickIsland.declared.bootData && !clickIsland.declared.runtimeScript, "not declared interaction");
  check("interaction island load", clickIsland.atLoad.length === 0, `${clickIsland.atLoad.length} script requests at load`);

  // 5b. resumeAtLoad: the page carries the marker and fetches the runtime at load, and its onMounted runs without any
  //     interaction. A page with the same hook but no opt-in loads nothing and does not mount until it is touched.
  async function mountState(path) {
    const context = await app.browser.newContext();
    const page = await context.newPage();
    const scripts = [];
    page.on("response", (response) => {
      if (response.request().resourceType() === "script") scripts.push(new URL(response.url()).pathname);
    });
    await page.goto(`http://127.0.0.1:${app.port}${path}`, { waitUntil: "load" });
    await page.waitForTimeout(500);
    const mounted = await page.evaluate(() => Boolean(window.__mounted));
    const html = await (await fetch(`http://127.0.0.1:${app.port}${path}`)).text();
    await context.close();
    return { scripts, mounted, declared: declaredFromHtml(html) };
  }
  const atLoad = await mountState("/m-resume-at-load");
  rows.push({ path: "/m-resume-at-load", declared: atLoad.declared, atLoad: atLoad.scripts, interacted: null, teleported: false });
  check("resumeAtLoad fetches the runtime", hasRuntimeChunk(atLoad.scripts), "the runtime did not load at load");
  check("resumeAtLoad mounts", atLoad.mounted, "onMounted did not run without an interaction");
  const notOptedIn = await mountState("/m-mounted");
  rows.push({ path: "/m-mounted", declared: notOptedIn.declared, atLoad: notOptedIn.scripts, interacted: null, teleported: false });
  check("mounted-only page loads nothing", notOptedIn.scripts.length === 0, `${notOptedIn.scripts.length} script requests at load`);
  check("mounted-only page waits", !notOptedIn.mounted, "onMounted ran without an interaction on a page that did not opt in");

  // 6. Client navigation, the behaviour the lifecycle page documents: an internal link on a resumed page is intercepted,
  //    asks /__resux/route for the destination and updates the page with no document request; a page with no runtime has
  //    nothing to intercept it, so the same click is a full document load. Measured at main 5859bcf: 2,124 B and 53-73 ms
  //    against 11,045 B and 110 ms on this machine.
  async function navigate(start, resumeSelector) {
    const context = await app.browser.newContext();
    const page = await context.newPage();
    const requests = [];
    page.on("request", (request) => requests.push({ url: new URL(request.url()).pathname, type: request.resourceType() }));
    await page.goto(`http://127.0.0.1:${app.port}${start}`, { waitUntil: "load" });
    if (resumeSelector) {
      await page.locator(resumeSelector).click();
      await page.waitForTimeout(400);
    }
    const before = requests.length;
    const started = Date.now();
    let ms = null;
    try {
      await page.click("#go");
      await page.waitForFunction(() => document.querySelector("h1")?.textContent.trim() === "Target", null, { timeout: 8000 });
      ms = Date.now() - started;
    } catch {}
    const during = requests.slice(before);
    const result = {
      ms,
      document: during.filter((entry) => entry.type === "document").map((entry) => entry.url),
      route: during.filter((entry) => entry.url.includes("/__resux/route")).map((entry) => entry.url),
      heading: await page.locator("h1").innerText().catch(() => ""),
    };
    await context.close();
    return result;
  }
  const clientNav = await navigate("/m-nav-home", "#inc");
  rows.push({ path: "/m-nav-home -> /m-nav-target", nav: `client navigation, ${clientNav.ms ?? "?"} ms`, atLoad: clientNav.document, interacted: null, teleported: false });
  check("client navigation intercepts", clientNav.document.length === 0, `a document request was made: ${clientNav.document.join(", ")}`);
  check("client navigation asks the route endpoint", clientNav.route.length === 1, `${clientNav.route.length} /__resux/route requests`);
  check("client navigation lands", clientNav.heading === "Target", `heading is "${clientNav.heading}"`);
  const fullNav = await navigate("/m-none", null);
  rows.push({ path: "/m-none -> /m-nav-target", nav: `full document load, ${fullNav.ms ?? "?"} ms`, atLoad: fullNav.document, interacted: null, teleported: false });
  check("no-runtime navigation is a full load", fullNav.document.length === 1, `${fullNav.document.length} document requests`);
  check("no-runtime navigation lands", fullNav.heading === "Target", `heading is "${fullNav.heading}"`);

  await app.close();

  const pluginApp = await startBrowserApp(pluginFiles, "m-none", { template: "minimal", projectName: "boot-modes-plugin" });
  try {
    const html = await (await fetch(`http://127.0.0.1:${pluginApp.port}/m-none`)).text();
    const context = await pluginApp.browser.newContext();
    const page = await context.newPage();
    const scripts = [];
    page.on("response", (response) => {
      if (response.request().resourceType() === "script") scripts.push(new URL(response.url()).pathname);
    });
    await page.goto(`http://127.0.0.1:${pluginApp.port}/m-none`, { waitUntil: "load" });
    await page.waitForTimeout(400);
    await context.close();
    const declared = {
      runtimeScript: /<script[^>]+src="[^"]*runtime-client[^"]*"/.test(html),
      payload: /id="__rx_payload"/.test(html),
      bootData: /id="__rxb"/.test(html),
    };
    rows.push({ path: "/m-none + client plugin", declared, atLoad: scripts, interacted: null, teleported: false });
    check("client plugin eager", declared.runtimeScript, "a page with a client plugin carried no runtime script tag");
    check("client plugin boot", !declared.bootData, "a page with a client plugin still carried a resume bootstrap");
    check("client plugin runtime at load", hasRuntimeChunk(scripts), "the runtime did not load at load");
  } finally {
    await pluginApp.close();
  }
} finally {
  await app.close();
}

if (json) {
  console.log(JSON.stringify({ failures, rows }, null, 2));
} else {
  console.log("\nboot modes: declared in the document, applied in the browser\n");
  for (const row of rows) {
    if (row.nav) {
      console.log(`${row.path.padEnd(24)} ${row.nav.padEnd(34)} document requests ${row.atLoad.length}`);
      continue;
    }
    const declared = row.declared.runtimeScript ? "eager" : row.declared.bootData ? "interaction" : "none";
    const applied = row.atLoad.length === 0 ? "nothing at load" : hasRuntimeChunk(row.atLoad) ? "runtime at load" : `${row.atLoad.length} scripts at load`;
    console.log(`${row.path.padEnd(24)} declared ${declared.padEnd(12)} applied ${applied.padEnd(16)} scripts at load ${String(row.atLoad.length).padStart(2)}`);
  }
}
if (failures.length > 0) {
  console.error(`\n${failures.length} boot-mode failure(s):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exitCode = 1;
}
