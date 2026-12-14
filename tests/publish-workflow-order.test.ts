import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The publish job verifies that a package is installable after publishing it, and the order of those steps is the whole
// point: the create package was verified before it was published, gated on whether the package NAME exists on npm, which
// is true on every release after the first. The next release would have checked create-resuxjs@<version> before that
// version existed, waited out the whole retry budget and failed the job after the framework package had already
// published. This holds the order, the re-run case, and the job budget that the retries have to fit inside.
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
  const attempts = Number(/--attempts (\d+)/.exec(step.text)?.[1] ?? "0");
  const delay = Number(/--delay-ms (\d+)/.exec(step.text)?.[1] ?? "0");
  return attempts * delay;
}

describe("the publish job verifies a package after it publishes it", () => {
  it("verifies the create package after publishing it, not before", () => {
    const { steps } = publishJobSteps();
    const publish = stepNamed(steps, "Publish create package with provenance");
    const verify = stepNamed(steps, "Verify the create package is installable");
    expect(verify.index).toBeGreaterThan(publish.index);
  });

  it("runs the create verify on a re-run, where the version already exists", () => {
    const { steps } = publishJobSteps();
    const verify = stepNamed(steps, "Verify the create package is installable");
    // `create_package` only runs when the version is missing, so a condition on it alone skips the verify on exactly the
    // re-run the check exists for.
    expect(verify.text).toMatch(/if: .*create_published\.outputs\.exists == 'true'/);
  });

  it("gives the job enough time for both verifies at the full retry budget", () => {
    const { steps, timeoutMinutes } = publishJobSteps();
    const verifies = steps.filter((step) => step.name.startsWith("Verify the ") && step.name.endsWith(" is installable"));
    expect(verifies).toHaveLength(2);
    const worstCaseMs = verifies.reduce((total, step) => total + retryBudgetMs(step), 0);
    expect(worstCaseMs).toBeGreaterThan(0);
    // Five minutes of slack for checkout, install and the publishes themselves, on top of the waiting.
    expect(timeoutMinutes * 60_000).toBeGreaterThanOrEqual(worstCaseMs + 5 * 60_000);
  });

  it("keeps a retry budget per check that a slow tarball cannot outlast", () => {
    const { steps } = publishJobSteps();
    const verifies = steps.filter((step) => step.name.startsWith("Verify the ") && step.name.endsWith(" is installable"));
    for (const step of verifies) {
      // 1.12.0: the publish step reported success at 14:23:33Z and the framework tarball answered 404 for every attempt
      // of a ten minute budget, only starting to serve at about 14:38. A budget shorter than that lag fails a publish
      // that already happened, which is a red run for a registry that was merely slow.
      expect(retryBudgetMs(step), `${step.name} waits long enough for a slow registry`).toBeGreaterThanOrEqual(15 * 60_000);
    }
  });

  it("finds the publish steps, so an empty read cannot pass for a correct one", () => {
    const { steps } = publishJobSteps();
    expect(steps.length).toBeGreaterThan(8);
  });
});
