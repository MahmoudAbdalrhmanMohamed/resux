import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Run 48984846931 on v1.11.0 failed sixteen seconds in: the publish job had no checkout, so the installability check
// ran `node scripts/verify-published-package.mjs` in a workspace holding only the downloaded tarballs, died on a missing
// module, and never made a single retry attempt - while the framework publish step had already reported success. These
// hold the two things that made that possible: a job that runs a repository script without a checkout, and a check that
// runs before the thing it is supposed to guard.
const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const workflowPath = path.join(repoRoot, ".github", "workflows", "npm-publish.yml");

interface Step {
  name: string;
  /** Everything from this step's `- name:` up to the next step, which is where its `uses:` and `run:` live. */
  text: string;
}

interface Job {
  name: string;
  steps: Step[];
  /** The job's own lines, from its header to the next job. */
  lines: string[];
}

function jobs(): Job[] {
  // A Windows checkout writes CRLF and every pattern below is anchored to a line.
  const lines = readFileSync(workflowPath, "utf8").split(/\r?\n/);
  const result: Job[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const jobMatch = /^ {2}([A-Za-z0-9_-]+):$/.exec(lines[index]);
    if (!jobMatch) {
      continue;
    }
    let end = lines.length;
    for (let next = index + 1; next < lines.length; next += 1) {
      if (/^ {2}[A-Za-z0-9_-]+:$/.test(lines[next])) {
        end = next;
        break;
      }
    }
    const body = lines.slice(index, end);
    const steps: Step[] = [];
    for (let stepIndex = 0; stepIndex < body.length; stepIndex += 1) {
      const match = /^ {6}- name: (.+)$/.exec(body[stepIndex]);
      if (!match) {
        continue;
      }
      let stop = body.length;
      for (let next = stepIndex + 1; next < body.length; next += 1) {
        if (/^ {6}- name: /.test(body[next])) {
          stop = next;
          break;
        }
      }
      steps.push({ name: match[1].trim(), text: body.slice(stepIndex, stop).join("\n") });
    }
    result.push({ name: jobMatch[1], steps, lines: body });
  }
  return result;
}

/** Every `node scripts/<file>` and `bash scripts/<file>` a step's run block invokes. */
function repositoryScripts(step: Step): string[] {
  const found: string[] = [];
  for (const match of step.text.matchAll(/\b(?:node|bash|sh)\s+(scripts\/[A-Za-z0-9._/-]+\.mjs|scripts\/[A-Za-z0-9._/-]+\.sh)/g)) {
    found.push(match[1]);
  }
  return found;
}

function isCheckout(step: Step): boolean {
  return /uses: actions\/checkout@/.test(step.text);
}

describe("every publish job step runs in a workspace that has what it runs", () => {
  it("finds the jobs and their steps, so an empty parse cannot pass this file", () => {
    const parsed = jobs();
    expect(parsed.length).toBeGreaterThan(1);
    const publish = parsed.find((job) => job.name === "publish");
    expect(publish, "npm-publish.yml has a publish job").toBeTruthy();
    expect(publish?.steps.length ?? 0).toBeGreaterThan(5);
  });

  it("runs no repository script that does not exist in the checkout", () => {
    const missing: string[] = [];
    for (const job of jobs()) {
      for (const step of job.steps) {
        for (const script of repositoryScripts(step)) {
          if (!existsSync(path.join(repoRoot, script))) {
            missing.push(`${job.name} / ${step.name}: ${script}`);
          }
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("gives every job that runs a repository script a checkout before it", () => {
    const offenders: string[] = [];
    for (const job of jobs()) {
      job.steps.forEach((step, index) => {
        if (repositoryScripts(step).length === 0) {
          return;
        }
        const checkoutBefore = job.steps.slice(0, index).some(isCheckout);
        if (!checkoutBefore) {
          offenders.push(`${job.name} / ${step.name}: ${repositoryScripts(step).join(", ")}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("pins the publish job's checkout to the release tag the validate job checked", () => {
    const publish = jobs().find((job) => job.name === "publish");
    const checkout = publish?.steps.find(isCheckout);
    expect(checkout, "the publish job has a checkout").toBeTruthy();
    expect(checkout?.text).toContain("ref: refs/tags/v${{ needs.validate.outputs.package_version }}");
    expect(checkout?.text).toContain("persist-credentials: false");
  });

  it("grants contents: read to every job that checks out", () => {
    const offenders: string[] = [];
    for (const job of jobs()) {
      if (!job.steps.some(isCheckout)) {
        continue;
      }
      const start = job.lines.findIndex((line) => /^ {4}permissions:$/.test(line));
      const granted = new Set<string>();
      if (start >= 0) {
        for (const line of job.lines.slice(start + 1)) {
          const match = /^ {6}([A-Za-z-]+): (\S+)$/.exec(line);
          if (!match) {
            break;
          }
          granted.add(match[1]);
        }
      }
      if (!granted.has("contents")) {
        offenders.push(job.name);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("asserts the installability check is present before the first publish goes out", () => {
    const publish = jobs().find((job) => job.name === "publish");
    const steps = publish?.steps ?? [];
    const assertIndex = steps.findIndex((step) => step.name === "Assert the installability check is present");
    expect(assertIndex, "the publish job asserts the script exists").toBeGreaterThan(-1);
    expect(steps[assertIndex].text).toContain("test -f scripts/verify-published-package.mjs");
    const firstPublish = steps.findIndex((step) => /npm publish/.test(step.text));
    expect(firstPublish).toBeGreaterThan(-1);
    expect(assertIndex).toBeLessThan(firstPublish);
  });
});
