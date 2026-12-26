// Measures a real re-render in a scaffolded app in Chromium: a page with a v-for list in a block, where a click
// changes a value every row reads. Prints the median click-to-painted-update time.
// Run: node scripts/bench-block-render-app.mjs   (needs `npm run build` and playwright-core + Chrome)
import { startBrowserApp } from './browser-harness.mjs';

const rows = Number(process.env.BENCH_ROWS ?? 500);
const files = {
  'pages/bench-block.vue': `<script setup lang="ts">\nconst n = ref(0)\nconst items = ref(Array.from({ length: ${rows} }, (_, i) => ({ id: i + 1 })))\nfunction bump() { n.value++ }\n</script>\n<template>\n  <main>\n    <button id="b" @click="bump">bump</button>\n    <div id="list">\n      <p v-for="it in items" :key="it.id" class="row">item {{ it.id }} {{ n }}</p>\n    </div>\n  </main>\n</template>\n`,
};

// No resume probe here, for the reason benchmark.mjs gives: the probe adds a route, and a benchmark has to measure the
// app it names.
const app = await startBrowserApp(files, 'bench-block', { resumeProbe: false });
try {
  const page = await app.browser.newPage();
  await page.goto(`http://127.0.0.1:${app.port}/bench-block`);
  await page.waitForSelector('#b', { timeout: 20000 });
  await page.waitForSelector('#list .row', { timeout: 20000 });
  const times = await page.evaluate(async () => {
    const button = document.getElementById('b');
    const list = document.getElementById('list');
    const out = [];
    for (let i = 0; i < 7; i++) {
      const t0 = performance.now();
      await new Promise((resolve) => {
        const observer = new MutationObserver(() => { observer.disconnect(); requestAnimationFrame(() => resolve()); });
        observer.observe(list, { subtree: true, childList: true, characterData: true, attributes: true });
        button.click();
      });
      out.push(performance.now() - t0);
    }
    return out;
  });
  const sorted = [...times].slice(2).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  console.log(JSON.stringify({ rows, times: times.map((t) => Number(t.toFixed(2))), medianMs: Number(median.toFixed(2)) }));
} finally {
  await app.close();
}
