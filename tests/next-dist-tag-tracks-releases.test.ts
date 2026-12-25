import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// `next` is the tag a reader reaches for when they want the newest thing. A stable release used to leave it where it
// was, so `npm i resuxjs@next` installed 1.18.0 while `latest` was 1.18.2, and the README carried a warning telling
// people not to trust it. A dist-tag that resolves backwards is a trap with no precedent: every framework that keeps a
// `next` line moves it forward on every publish.
//
// So the job that moves it runs on a release event as well as on a dispatch, and it refuses any move that would lower
// the tag. These hold the trigger, the guard's place in front of the write, and the two documents that described the
// old behaviour.

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const workflow = readFileSync(path.join(repoRoot, ".github", "workflows", "npm-publish.yml"), "utf8");
const readme = readFileSync(path.join(repoRoot, "README.md"), "utf8");
const contributing = readFileSync(path.join(repoRoot, "CONTRIBUTING.md"), "utf8");

function jobText(name: string): string {
  const lines = workflow.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `  ${name}:`);
  if (start < 0) throw new Error(`npm-publish.yml has no ${name} job`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^ {2}[A-Za-z0-9_-]+:$/.test(lines[index]!)) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

describe("the next dist-tag tracks every release", () => {
  const job = jobText("dist-tag-next");

  it("runs on a release, not only on a dispatch", () => {
    expect(job).toMatch(/if: .*github\.event_name == 'release'/);
    expect(job).toMatch(/if: .*github\.event_name == 'workflow_dispatch'/);
  });

  it("refuses a move that would lower the tag, before it writes anything", () => {
    const guardAt = job.indexOf("Refuse to move next backwards");
    const moveAt = job.indexOf("Move next, leaving latest alone");
    expect(guardAt).toBeGreaterThan(-1);
    expect(moveAt).toBeGreaterThan(guardAt);
    const guard = job.slice(guardAt, moveAt);
    expect(guard).toContain("guard-release-dist-tag.mjs");
    expect(guard).toMatch(/--tag next/);
    // Both packages, or one of them can be left behind while the other moves.
    expect(guard).toContain("--name resuxjs");
    expect(guard).toContain("--create-name create-resuxjs");
  });

  it("still moves only next, and still proves latest did not move", () => {
    const move = job.slice(job.indexOf("Move next, leaving latest alone"));
    expect(move).toContain('npm dist-tag add "resuxjs@${VERSION}" next');
    expect(move).toContain('npm dist-tag add "create-resuxjs@${VERSION}" next');
    expect(move).toMatch(/latest for resuxjs moved from/);
  });

  it("leaves no document claiming next can point at an older stable", () => {
    expect(readme).not.toMatch(/`next` does not follow `latest`/);
    expect(readme).toMatch(/`next` tracks every release/);
    expect(contributing).not.toMatch(/the dist-tag job runs only on a dispatch, so nothing else moves `next`/);
  });
});
