// Measures one regex literal at two input sizes, ten times apart, and decides from the ratio.
// Runs in its own worker so a pattern that never finishes costs one deadline, not the run.
import { parentPort, workerData } from "node:worker_threads";

const { body, flags, small, large, repeats, floorMs, ceilingMs, minGrowthMs } = workerData;

// Ten times the input is ten times the work for a linear pattern and a hundred for a quadratic
// one. 25 sits far enough above 10 that a loaded runner cannot reach it by being noisy, and far
// enough below 100 that a real quadratic pattern cannot hide under it. The ratio is the only
// thing that can fail a pattern. The ceiling below only stops a measurement that will not
// finish, so the pattern can be re-measured at a smaller pair of sizes: it never decides a
// verdict, because any absolute millisecond number can be inflated by a loaded runner.
const RATIO_LIMIT = workerData.ratioLimit ?? 25;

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
  // The failing suffix has to be a character the run cannot absorb. Using "x" for every run meant a run of x's
  // against /x+$/ matched at position 0, so the trailing-anchor class was measured as linear and passed.
  for (const character of unique.slice(0, 3)) {
    const suffix = character === "x" ? "y" : "x";
    push(`${character}-run-fail`, (n) => character.repeat(n) + suffix);
  }
  for (const character of unique.slice(0, 2)) push(`${character}-run`, (n) => character.repeat(n));
  push("space-run-fail", (n) => " ".repeat(n) + "x");
  push("digit-run-fail", (n) => "1".repeat(n) + "x");
  const prefix = patternBody.match(/^[A-Za-z]{2,}/);
  if (prefix) push("prefix-repeat", (n) => prefix[0].repeat(Math.ceil(n / prefix[0].length)));
  return shapes;
}

// The minimum of several runs, never a mean or a median: the scheduler can add time to a run but
// never subtract it, so the fastest run is the closest thing to the cost of the pattern itself.
// `breakAbove` lets the small measurement stop early once it is already too slow to be worth
// continuing; the large measurement is always timed in full, with the parent deadline as its
// only backstop, so a real ratio is never replaced by a truncated one.
function cost(regex, input, breakAbove) {
  let best = Infinity;
  for (let attempt = 0; attempt < repeats; attempt += 1) {
    regex.lastIndex = 0;
    const started = process.hrtime.bigint();
    regex.test(input);
    const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
    if (elapsed < best) best = elapsed;
    if (best > breakAbove) break;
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
  const smallCost = cost(regex, shape.make(small), ceilingMs);
  // Report the small measurement before attempting the large one, so a hang on the large input
  // still arrives with the evidence that the pattern was cheap at ten times less input.
  parentPort.postMessage({ type: "small", label: shape.label, small: smallCost });
  if (smallCost > ceilingMs) {
    const row = { label: shape.label, small: smallCost, large: null, ratio: null, verdict: "incomplete", tooSlow: true, reason: `${Math.round(smallCost)} ms at ${small} characters, so the ten-times input is not attempted at this size` };
    rows.push(row);
    parentPort.postMessage({ type: "row", row });
    continue;
  }
  const largeCost = cost(regex, shape.make(large), Infinity);
  // A small measurement under the floor is timer noise, so the ratio is computed against the
  // floor instead of the measurement itself: that understates the growth and never invents one.
  const trustedSmall = Math.max(smallCost, floorMs);
  const ratio = largeCost / trustedSmall;
  // Growth in absolute time, which is the part a scheduler cannot fake and a floor cannot cap. A
  // row fails only when the ratio exceeds the limit and the larger measurement is this much slower
  // in real milliseconds; below the margin the row is reported and cannot fail the job.
  const growth = largeCost - smallCost;
  const trusted = growth >= minGrowthMs;
  const failed = trusted && ratio > RATIO_LIMIT;
  const row = {
    label: shape.label,
    small: smallCost,
    large: largeCost,
    growth,
    ratio,
    trusted,
    verdict: failed ? "fail" : "pass",
    reason: failed
      ? `ratio ${ratio.toFixed(1)} against a limit of ${RATIO_LIMIT}, and ${growth.toFixed(1)}ms slower on the ten-times input`
      : trusted
        ? ""
        : `only ${growth.toFixed(2)}ms slower on the ten-times input, under the ${minGrowthMs}ms needed to read a ratio as growth`,
  };
  rows.push(row);
  parentPort.postMessage({ type: "row", row });
}

parentPort.postMessage({ type: "done", rows });
