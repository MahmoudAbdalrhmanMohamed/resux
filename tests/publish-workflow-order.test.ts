import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The publish job publishes under a staging tag, verifies that each tarball serves, and only then moves the release tag.
// The order of those steps is the whole point, twice over. The create package was once verified before it was published,
// gated on whether the package NAME exists on npm, which is true on every release after the first, so the next release
// checked create-resuxjs@<version> before that version existed and failed the job after the framework package had already
// published. And on 1.15.1 create-resuxjs@latest pointed at a version whose tarball answered 404 for about four minutes,
// because the release tag moved at publish time. This holds the order, the re-run case, the staging tag before the
// release tag, and the job budget the retries have to fit inside.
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
    const verify = stepNamed(steps, "Verify the create tarball serves under the staging tag");
    expect(verify.index).toBeGreaterThan(publish.index);
  });

  it("runs the create verify on a re-run, where the version already exists", () => {
    const { steps } = publishJobSteps();
    const verify = stepNamed(steps, "Verify the create tarball serves under the staging tag");
    // `create_package` only runs when the version is missing, so a condition on it alone skips the verify on exactly the
    // re-run the check exists for.
    expect(verify.text).toMatch(/if: .*create_published\.outputs\.exists == 'true'/);
  });

  it("gives the job enough time for every verify at the full retry budget", () => {
    const { steps, timeoutMinutes } = publishJobSteps();
    const verifies = steps.filter(
      (step) => step.name.endsWith(" serves under the staging tag") || step.name.endsWith(" installable from the release tag"),
    );
    // One staging check per package plus the read-back that proves the release tag points at both.
    expect(verifies).toHaveLength(3);
    const worstCaseMs = verifies.reduce((total, step) => total + retryBudgetMs(step), 0);
    expect(worstCaseMs).toBeGreaterThan(0);
    // Five minutes of slack for checkout, install and the publishes themselves, on top of the waiting.
    expect(timeoutMinutes * 60_000).toBeGreaterThanOrEqual(worstCaseMs + 5 * 60_000);
  });

  it("keeps a retry budget per check that a slow tarball cannot outlast", () => {
    const { steps } = publishJobSteps();
    const verifies = steps.filter(
      (step) => step.name.endsWith(" serves under the staging tag") || step.name.endsWith(" installable from the release tag"),
    );
    for (const step of verifies) {
      // 1.12.0: the publish step reported success at 14:23:33Z and the framework tarball answered 404 for every attempt
      // of a ten minute budget, only starting to serve at about 14:38. A budget shorter than that lag fails a publish
      // that already happened, which is a red run for a registry that was merely slow.
      // The read-back against the release tag carries the long budget: it is the check that a person installing from
      // latest is answered. The staging checks only have to see the tarball appear, which is minutes at worst, and a
      // short budget there fails the job before the release tag moves - the safe direction.
      const floor = step.name.includes("release tag") ? 15 * 60_000 : 5 * 60_000;
      expect(retryBudgetMs(step), `${step.name} waits long enough for a slow registry`).toBeGreaterThanOrEqual(floor);
    }
  });

  it("moves the release tag only after both tarballs have served", () => {
    const { steps } = publishJobSteps();
    const frameworkStaging = stepNamed(steps, "Verify the framework tarball serves under the staging tag");
    const createStaging = stepNamed(steps, "Verify the create tarball serves under the staging tag");
    const move = stepNamed(steps, "Point the release dist-tag at this version");
    expect(move.index).toBeGreaterThan(frameworkStaging.index);
    expect(move.index).toBeGreaterThan(createStaging.index);
    // Published under a staging tag, never straight to the release tag: a publish that cannot be un-tagged is what put
    // latest on a version whose tarball was still missing.
    const frameworkPublish = stepNamed(steps, "Publish framework package with provenance");
    const createPublish = stepNamed(steps, "Publish create package with provenance");
    for (const step of [frameworkPublish, createPublish]) {
      expect(step.text).toContain('--tag "staging-');
      expect(step.text).not.toContain('--tag "${DIST_TAG}"');
    }
  });

  it("finds the publish steps, so an empty read cannot pass for a correct one", () => {
    const { steps } = publishJobSteps();
    expect(steps.length).toBeGreaterThan(8);
  });

  it("moves the release tag only in the run that published the version", () => {
    const { steps } = publishJobSteps();
    const move = stepNamed(steps, "Point the release dist-tag at this version");
    // A re-run, or a dispatch from a ref whose package.json is an older version, published nothing. Without this
    // condition the step repoints the release tag at that older version, which moves latest backwards in a green run.
    expect(move.text).toMatch(/if: steps\.framework_published\.outputs\.exists == 'false'/);
  });

  it("refuses to lower the release tag, reading it before it writes", () => {
    const { steps } = publishJobSteps();
    const move = stepNamed(steps, "Point the release dist-tag at this version");
    // The `if:` cannot see a release that landed while this run was waiting on the registry, so the tag is read and
    // compared before anything writes it.
    expect(move.text).toContain("guard-release-dist-tag.mjs");
    const read = move.text.indexOf("dist-tags.${DIST_TAG}");
    const guard = move.text.indexOf("guard-release-dist-tag.mjs");
    const write = move.text.indexOf("npm dist-tag add");
    expect(read).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(read);
    expect(write).toBeGreaterThan(guard);
  });

  it("verifies a version that predates the staging tag under the release tag", () => {
    const { steps } = publishJobSteps();
    for (const name of [
      "Verify the framework tarball serves under the staging tag",
      "Verify the create tarball serves under the staging tag",
    ]) {
      const verify = stepNamed(steps, name);
      // A version published before this workflow used staging tags has no staging-<version> tag, so a re-run for it
      // would wait out the budget on a tag that was never created and fail a package that is fine.
      expect(verify.text).toContain("staging-${PACKAGE_VERSION}");
      expect(verify.text).toContain('VERIFY_TAG="${DIST_TAG}"');
      expect(verify.text).toContain('PUBLISHED_THIS_RUN:');
      // The step says which tag it verified, so a red or green run is readable without guessing.
      expect(verify.text).toMatch(/echo "verifying .*\$\{VERIFY_TAG\}/);
    }
  });
});
