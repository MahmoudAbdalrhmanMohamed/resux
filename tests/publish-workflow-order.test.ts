import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The publish job publishes under a staging tag, verifies that each tarball serves, and only then moves the release
// tag. The order is the point, twice over: the create package was once verified before it was published, and on
// 1.15.1 the release tag moved at publish time so latest pointed at a version whose tarball answered 404.
//
// These hold the order, the re-run case, the tag choice, and the job budget. They also hold the two things 1.15.2
// taught: a condition keyed to "this run published the version" strands a partial publish, because the framework
// version stays on the registry and a retry publishes nothing there, so the guard decides instead; and a verify that
// assumes the staging tag fails a retry that found the package on the release tag.
const workflowPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".github",
  "workflows",
  "npm-publish.yml",
);

interface Step {
  name: string;
  index: number;
  text: string;
}

function publishJobSteps(): { steps: Step[]; timeoutMinutes: number } {
  // A Windows checkout writes CRLF, and every pattern here is anchored to a line, so the carriage return has to go.
  const lines = readFileSync(workflowPath, "utf8").split(/\r?\n/);
  const start = lines.findIndex((line) => /^ {2}publish:$/.test(line));
  if (start < 0) {
    throw new Error("npm-publish.yml has no publish job");
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^ {2}[A-Za-z0-9_-]+:$/.test(lines[index])) {
      end = index;
      break;
    }
  }
  const job = lines.slice(start, end);
  const timeoutLine = job.find((line) => /^ {4}timeout-minutes: \d+$/.test(line));
  const timeoutMinutes = timeoutLine ? Number(timeoutLine.split(":")[1].trim()) : 0;
  const steps: Step[] = [];
  for (let index = 0; index < job.length; index += 1) {
    const match = /^ {6}- name: (.+)$/.exec(job[index]);
    if (!match) {
      continue;
    }
    let stop = job.length;
    for (let next = index + 1; next < job.length; next += 1) {
      if (/^ {6}- name: /.test(job[next])) {
        stop = next;
        break;
      }
    }
    steps.push({ name: match[1].trim(), index: steps.length, text: job.slice(index, stop).join("\n") });
  }
  return { steps, timeoutMinutes };
}

function stepNamed(steps: Step[], name: string): Step {
  const step = steps.find((entry) => entry.name === name);
  if (!step) {
    throw new Error(`npm-publish.yml has no step named "${name}"`);
  }
  return step;
}

function retryBudgetMs(step: Step): number {
  // A step can carry two waits now - the tag lookup and then the tarball check - so the budget is the largest pair it
  // asks for, not whichever one happens to come first. Reading only the first would score the two-minute tag lookup
  // and call a step that waits sixteen minutes for the tarball under-budgeted.
  const budgets: number[] = [];
  const pattern = /--attempts (\d+)[\s\S]*?--delay-ms (\d+)/g;
  for (const match of step.text.matchAll(pattern)) {
    budgets.push(Number(match[1]) * Number(match[2]));
  }
  return budgets.length === 0 ? 0 : Math.max(...budgets);
}

const frameworkVerify = "Verify the framework tarball serves under the tag that exists for it";
const createVerify = "Verify the create tarball serves under the tag that exists for it";
const releaseVerify = "Verify both packages are installable from the release tag";

describe("the publish job verifies a package after it publishes it", () => {
  it("verifies the create package after publishing it, not before", () => {
    const { steps } = publishJobSteps();
    const publish = stepNamed(steps, "Publish create package with provenance");
    const verify = stepNamed(steps, createVerify);
    expect(verify.index).toBeGreaterThan(publish.index);
  });

  it("runs the create verify on a re-run, where the version already exists", () => {
    const { steps } = publishJobSteps();
    const verify = stepNamed(steps, createVerify);
    // `create_package` only runs when the version is missing, so a condition on it alone skips the verify on exactly the
    // re-run the check exists for.
    expect(verify.text).toMatch(/if: .*create_published\.outputs\.exists == 'true'/);
  });

  it("gives the job enough time for every verify at the full retry budget", () => {
    const { steps, timeoutMinutes } = publishJobSteps();
    const verifies = [stepNamed(steps, frameworkVerify), stepNamed(steps, createVerify), stepNamed(steps, releaseVerify)];
    // Two staging checks and the read-back that proves the release tag points at both.
    expect(verifies).toHaveLength(3);
    const worstCaseMs = verifies.reduce((total, step) => total + retryBudgetMs(step), 0);
    expect(worstCaseMs).toBeGreaterThan(0);
    // The three waits run one after another, so the timeout has to cover all three plus the publish, the downloads and
    // the checkout. 1.15.2 failed on a budget that did not: five minutes of waiting inside a fifty-minute job that also
    // had to publish.
    expect(timeoutMinutes * 60_000).toBeGreaterThanOrEqual(worstCaseMs + 5 * 60_000);
  });

  it("keeps a retry budget per check that a slow tarball cannot outlast", () => {
    const { steps } = publishJobSteps();
    for (const step of [stepNamed(steps, frameworkVerify), stepNamed(steps, createVerify), stepNamed(steps, releaseVerify)]) {
      // 1.10.2 answered 404 for about nine minutes, 1.12.0 for about fifteen, and on 1.15.2 the framework tarball took
      // seven minutes while a five-minute budget ran out and failed a publish that had already landed.
      expect(retryBudgetMs(step), `${step.name} waits long enough for a slow registry`).toBeGreaterThanOrEqual(
        15 * 60_000,
      );
    }
  });

  it("moves the release tag only after both tarballs have served", () => {
    const { steps } = publishJobSteps();
    const move = stepNamed(steps, "Point the release dist-tag at this version");
    expect(move.index).toBeGreaterThan(stepNamed(steps, frameworkVerify).index);
    expect(move.index).toBeGreaterThan(stepNamed(steps, createVerify).index);
    // Published under a staging tag, never straight to the release tag: a publish that cannot be un-tagged is what put
    // latest on a version whose tarball was still missing.
    for (const step of [
      stepNamed(steps, "Publish framework package with provenance"),
      stepNamed(steps, "Publish create package with provenance"),
    ]) {
      expect(step.text).toContain('--tag "staging-');
      expect(step.text).not.toContain('--tag "${DIST_TAG}"');
    }
  });

  it("lets the guard decide whether the tag moves, rather than a condition on this run's publishes", () => {
    const { steps } = publishJobSteps();
    const move = stepNamed(steps, "Point the release dist-tag at this version");
    // 1.15.2: the framework published, the create package did not, and the run died. A retry publishes nothing for the
    // framework, so a condition keyed to "this run published the framework" skips the move for ever and leaves latest
    // on the previous version in a green run.
    expect(move.text).not.toMatch(/^ {8}if:/m);
    expect(move.text).toContain("guard-release-dist-tag.mjs");
  });

  it("reads the release tag before writing it, and checks both tarballs first", () => {
    const { steps } = publishJobSteps();
    const move = stepNamed(steps, "Point the release dist-tag at this version");
    const read = move.text.indexOf("dist-tags.${DIST_TAG}");
    const guard = move.text.indexOf("guard-release-dist-tag.mjs");
    const write = move.text.indexOf("npm dist-tag add");
    expect(read).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(read);
    expect(write).toBeGreaterThan(guard);
  });

  it("verifies the tag that exists for the version instead of assuming the staging tag", () => {
    const { steps } = publishJobSteps();
    for (const name of [frameworkVerify, createVerify]) {
      const verify = stepNamed(steps, name);
      // A retry may find the package on the staging tag, on the release tag, or - for a version published before the
      // staging tags existed - only on the release tag. The registry is asked which one points at the version.
      expect(verify.text).toContain("pick-published-tag.mjs");
      expect(verify.text).toContain("--dist-tag \"$VERIFY_TAG\"");
      // The step says which tag it verified, so a red or green run is readable without guessing.
      expect(verify.text).toMatch(/echo "verifying .*\$\{VERIFY_TAG\}/);
    }
  });

  it("finds the publish steps, so an empty read cannot pass for a correct one", () => {
    const { steps } = publishJobSteps();
    expect(steps.length).toBeGreaterThan(8);
  });
});
