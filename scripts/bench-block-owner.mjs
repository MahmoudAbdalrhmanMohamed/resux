// Measures the block-ownership question that a block patch asks once per child it holds.
// Run: node scripts/bench-block-owner.mjs [--json]
// It builds a happy-dom page with 200 filler rows plus one comment-range block holding N children, then asks the
// ownership question for every child, the way holdClientChildrenOfBlock does. Four implementations are compared on
// the same DOM: main's element-only check, #370 as first written (document walk per child), and #370 redesigned
// (one index per patch, and the context-free fallback that scans only the node's own siblings).
// happy-dom is not a browser: use the ratios and the scaling here, not the milliseconds.
import { Window } from 'happy-dom';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const REPO = new URL('..', import.meta.url).pathname;

function slice(src, header, stops) {
  const i = src.indexOf(header);
  if (i < 0) throw new Error('missing ' + header);
  let j = src.length;
  for (const s of stops) { const k = src.indexOf(s, i + header.length); if (k >= 0 && k < j) j = k; }
  return src.slice(i, j);
}

const mainSrc = execSync(`git -C ${REPO} show origin/main:src/runtime/client-source/part-07.ts`, { encoding: 'utf8' });
const beforeSrc = execSync(`git -C ${REPO} show HEAD:src/runtime/client-source/part-07.ts`, { encoding: 'utf8' });
const afterSrc = readFileSync(`${REPO}/src/runtime/client-source/part-07.ts`, 'utf8');

const beforeCode = slice(beforeSrc, 'function blockOwnerKey(node) {', ['function blockKeyOfRange'])
  + slice(beforeSrc, 'function innermostBlockRange(node) {', ['function blockKeyOfRange']);
const afterCode = slice(afterSrc, 'function blockOwnerKey(node, rangeIndex) {', ['function blockKeyOfRange'])
  + slice(afterSrc, 'function rangeOwnerOf(node) {', ['function blockKeyOfRange']);

const window = new Window({ url: 'https://bench.local/' });
globalThis.document = window.document;
globalThis.window = window;

const makeBefore = new Function(`${beforeCode}; return { owner: blockOwnerKey, index: () => null };`);
const makeAfter = new Function(`${afterCode}; return { owner: blockOwnerKey, index: buildBlockRangeIndex };`);
const before = makeBefore();
const after = makeAfter();

function build(n) {
  const filler = '<div class="row"><span>text</span><em>x</em></div>'.repeat(200);
  const children = Array.from({ length: n }, (_, i) => `<!--rx-c:s${i}::Child:${i}--><p class="child">child ${i}</p><!--/rx-c-->`).join('');
  window.document.body.innerHTML = `<div class="page">${filler}<div id="block"><!--rx-block:s0:b0-->${children}<!--/rx-block--></div></div>`;
  const nodes = [...window.document.querySelectorAll('#block > p.child')];
  const blockNodes = [...window.document.querySelector('#block').childNodes].filter((n) => n.nodeType === 8 && n.data === 'rx-block:s0:b0');
  return { nodes, roots: [...window.document.querySelector('#block').childNodes] };
}

function time(fn, passes) { const t0 = performance.now(); for (let p = 0; p < passes; p++) fn(); return performance.now() - t0; }

const rows = [];
for (const n of [10, 50, 200, 500]) {
  const { nodes, roots } = build(n);
  const passes = 5;
  const mainMs = time(() => { for (const first of nodes) { first.parentNode && first.parentNode.closest ? first.parentNode.closest('[data-rx-block]') : null; } }, passes);
  const beforeMs = time(() => { for (const first of nodes) before.owner(first); }, passes);
  const afterIndexMs = time(() => { const idx = after.index(roots); for (const first of nodes) after.owner(first, idx); }, passes);
  const afterFallbackMs = time(() => { for (const first of nodes) after.owner(first); }, passes);
  let comments = 0; const w = window.document.createTreeWalker(window.document, 128); while (w.nextNode()) comments++;
  rows.push({ children: n, commentNodes: comments, mainMs, beforeMs, afterIndexMs, afterFallbackMs });
}

if (process.argv.includes('--json')) { console.log(JSON.stringify(rows, null, 1)); }
else {
  console.log('children | comments | main ms | #370 as written ms | index per patch ms | fallback scan ms');
  for (const r of rows) console.log(`${r.children} | ${r.commentNodes} | ${r.mainMs.toFixed(1)} | ${r.beforeMs.toFixed(1)} | ${r.afterIndexMs.toFixed(1)} | ${r.afterFallbackMs.toFixed(1)}`);
}
