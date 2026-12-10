// Measures one regex literal at two input sizes, ten times apart, and decides from the ratio.
// Runs in its own worker so a pattern that never finishes costs one deadline, not the run.
import { parentPort, workerData } from "node:worker_threads";

const { body, flags, small, large, repeats, floorMs, ceilingMs } = workerData;

// Ten times the input is ten times the work for a linear pattern and a hundred for a quadratic
// one. 25 sits far enough above 10 that a loaded runner cannot reach it by being noisy, and far
// enough below 100 that a real quadratic pattern cannot hide under it.
const RATIO_LIMIT = 25;

function shapesFor(patternBody) {
  const shapes = [];
  const seen = new Set();
  const push = (label, make) => {
    if (seen.has(label) || shapes.length >= 6) return;
    seen.add(label);
    shapes.push({ label, make });
  };
  const classes = patternBody.match(/\[[^\]]*\]/g) || [];
  const representatives = [];
  for (const raw of classes) {
    const inner = raw.slice(1, -1).replace(/^\^/, "");
    const literal = inner.match(/[^\\\]]/);
    if (literal) representatives.push(literal[0]);
    if (inner.includes("\\d")) representatives.push("1");
    if (inner.includes("\\s")) representatives.push(" ");
    if (inner.includes("\\w")) representatives.push("a");
  }
  for (const character of patternBody.replace(/\\./g, "")) {
    if ("/;\"'<>|,(){}".includes(character)) representatives.push(character);
  }
  // A plain literal that carries a quantifier, like the y in /y+$/, is a run to try even when no
  // character class mentions it. Without this the sweep cannot see the trailing-anchor class.
  for (let index = 0; index < patternBody.length; index += 1) {
    if (!"+*{".includes(patternBody[index])) continue;
    let previous = index - 1;
    if (previous < 0) continue;
    if (patternBody[previous] === "\\") previous -= 1;
    if (previous < 0) continue;
    const character = patternBody[previous];
    if ("*+?})]|".includes(character)) continue;
    representatives.push(character);
  }
  const unique = [...new Set(representatives)];
  for (const character of unique.slice(0, 3)) push(`${character}-run-fail`, (n) => character.repeat(n) + "x");
  for (const character of unique.slice(0, 2)) push(`${character}-run`, (n) => character.repeat(n));
  push("space-run-fail", (n) => " ".repeat(n) + "x");
  push("digit-run-fail", (n) => "1".repeat(n) + "x");
  const prefix = patternBody.match(/^[A-Za-z]{2,}/);
  if (prefix) push("prefix-repeat", (n) => prefix[0].repeat(Math.ceil(n / prefix[0].length)));
  return shapes;
}

function cost(regex, input) {
  let best = Infinity;
  for (let attempt = 0; attempt < repeats; attempt += 1) {
    regex.lastIndex = 0;
    const started = process.hrtime.bigint();
    regex.test(input);
    const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
    if (elapsed < best) best = elapsed;
    // A single run already past the ceiling is proof enough; do not spend two more on it.
    if (best > ceilingMs) break;
  }
  return best;
}

let regex;
try {
  regex = new RegExp(body, flags);
} catch (error) {
  parentPort.postMessage({ error: `not a valid regex: ${String(error?.message || error)}`, rows: [] });
  process.exit(0);
}

const rows = [];
for (const shape of shapesFor(body)) {
  parentPort.postMessage({ type: "start", label: shape.label });
  const smallInput = shape.make(small);
  const smallCost = cost(regex, smallInput);
  if (smallCost > ceilingMs) {
    const row = { label: shape.label, small: smallCost, large: null, ratio: null, verdict: "fail", reason: `${Math.round(smallCost)} ms at only ${small} characters` };
    rows.push(row);
    parentPort.postMessage({ type: "row", row });
    continue;
  }
  // Report the small measurement before attempting the large one, so a hang on the large input
  // still arrives with the evidence that the pattern was cheap at ten times less input.
  parentPort.postMessage({ type: "small", label: shape.label, small: smallCost });
  const largeInput = shape.make(large);
  const largeCost = cost(regex, largeInput);
  if (largeCost > ceilingMs) {
    const row = { label: shape.label, small: smallCost, large: largeCost, ratio: null, verdict: "fail", reason: `${Math.round(largeCost)} ms at ${large} characters, above the ceiling any linear pattern could reach` };
    rows.push(row);
    parentPort.postMessage({ type: "row", row });
    continue;
  }
  // Below the floor the small measurement is timer noise, so the ratio means nothing; the
  // ceiling above is the only reliable signal for patterns that fast.
  if (smallCost < floorMs) {
    const row = { label: shape.label, small: smallCost, large: largeCost, ratio: null, verdict: "pass", reason: "below the timing floor" };
    rows.push(row);
    parentPort.postMessage({ type: "row", row });
    continue;
  }
  const ratio = largeCost / smallCost;
  const row = { label: shape.label, small: smallCost, large: largeCost, ratio, verdict: ratio > RATIO_LIMIT ? "fail" : "pass", reason: ratio > RATIO_LIMIT ? `ratio ${ratio.toFixed(1)} against a limit of ${RATIO_LIMIT}` : "" };
  rows.push(row);
  parentPort.postMessage({ type: "row", row });
}

parentPort.postMessage({ type: "done", rows });
