// The same measurement as bench-block-owner.mjs, in Chromium on a real parsed DOM instead of happy-dom.
// Run: node scripts/bench-block-owner-chromium.mjs
// Needs playwright-core and a Chrome binary (CHROME_BIN, default /usr/bin/google-chrome).
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const REPO = new URL('..', import.meta.url).pathname;

function slice(src, header, stops) {
  const i = src.indexOf(header);
  if (i < 0) throw new Error('missing ' + header);
  let j = src.length;
  for (const s of stops) { const k = src.indexOf(s, i + header.length); if (k >= 0 && k < j) j = k; }
  return src.slice(i, j);
}

const beforeSrc = execSync(`git -C ${REPO} show HEAD~1:src/runtime/client-source/part-07.ts`, { encoding: 'utf8' });
const afterSrc = readFileSync(`${REPO}/src/runtime/client-source/part-07.ts`, 'utf8');
const beforeCode = slice(beforeSrc, 'function blockOwnerKey(node) {', ['function blockKeyOfRange'])
  + slice(beforeSrc, 'function innermostBlockRange(node) {', ['function blockKeyOfRange']);
const afterCode = slice(afterSrc, 'function blockOwnerKey(node, rangeIndex) {', ['function blockKeyOfRange'])
  + slice(afterSrc, 'function rangeOwnerOf(node) {', ['function blockKeyOfRange']);

const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setContent('<div id="host"></div>');

const rows = await page.evaluate(({ beforeCode, afterCode }) => {
  const before = new Function(`${beforeCode}; return blockOwnerKey;`)();
  const afterFns = new Function(`${afterCode}; return { owner: blockOwnerKey, index: buildBlockRangeIndex };`)();
  const out = [];
  for (const n of [10, 50, 200, 500]) {
    const filler = '<div class="row"><span>text</span><em>x</em></div>'.repeat(200);
    const children = Array.from({ length: n }, (_, i) => `<!--rx-c:s${i}::Child:${i}--><p class="child">child ${i}</p><!--/rx-c-->`).join('');
    document.getElementById('host').innerHTML = `<div class="page">${filler}<div id="block"><!--rx-block:s0:b0-->${children}<!--/rx-block--></div></div>`;
    const nodes = [...document.querySelectorAll('#block > p.child')];
    const block = document.getElementById('block');
    const roots = [...block.childNodes];
    const passes = 5;
    const time = (fn) => { const t0 = performance.now(); for (let p = 0; p < passes; p++) fn(); return performance.now() - t0; };
    const mainMs = time(() => { for (const first of nodes) { first.parentNode && first.parentNode.closest ? first.parentNode.closest('[data-rx-block]') : null; } });
    const beforeMs = time(() => { for (const first of nodes) before(first); });
    const afterIndexMs = time(() => { const idx = afterFns.index(roots); for (const first of nodes) afterFns.owner(first, idx); });
    out.push({ children: n, mainMs, beforeMs, afterIndexMs });
  }
  return out;
}, { beforeCode, afterCode });

await browser.close();
console.log('children | main ms | #370 as written ms | index per patch ms');
for (const r of rows) console.log(`${r.children} | ${r.mainMs.toFixed(2)} | ${r.beforeMs.toFixed(2)} | ${r.afterIndexMs.toFixed(2)}`);
