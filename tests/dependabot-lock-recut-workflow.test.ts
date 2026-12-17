// The recut workflow makes its decisions in shell and in expressions, where a mistake is invisible until a real
// Dependabot bump arrives: a pull-request lookup the API answers with an empty list, a trigger with no prefilter that
// fails for every CI completion in the repository, a payload field that does not exist, and a checkout that takes
// whatever the branch points at instead of the commit that was verified. Each of those fails quietly, so each is pinned
// here. These are tripwires over the file's text, not a substitute for running it: the pull-request form below was
// measured against the API, with an open pull request as the control.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(path.join(process.cwd(), ".github/workflows/dependabot-lock-recut.yml"), "utf8");

describe("the recut workflow's pull-request lookup", () => {
  it("asks for the head by owner, the form the pulls API accepts", () => {
    // `head=<user>:<branch>`. With the full owner/repo in the user position the API matches no user and returns an
    // empty list, so the job refuses every bump that does exist.
    expect(workflow).toContain("head=$GITHUB_REPOSITORY_OWNER:$PAYLOAD_BRANCH");
    expect(workflow).not.toContain("head=$GITHUB_REPOSITORY:$PAYLOAD_BRANCH");
  });
});

describe("the recut workflow's trigger", () => {
  it("starts only for a Dependabot pull request's CI completion", () => {
    // workflow_run has no branch filter of its own. Without this the job starts, and fails, for every CI completion in
    // the repository, which is how a real failure stops being visible.
    expect(workflow).toContain("github.event.workflow_run.event == 'pull_request'");
    expect(workflow).toContain("startsWith(github.event.workflow_run.head_branch, 'dependabot/')");
  });
});

describe("the recut workflow's checkout", () => {
  it("fetches the branch only after the API has said whose pull request it is", () => {
    // SonarCloud's githubactions:S7631: a workflow_run workflow that checks out a pull request head is fetching code a
    // pull request controls. The gate makes that order structural instead of a consequence of the step above exiting.
    expect(workflow).toContain("id: verify");
    expect(workflow).toContain("if: steps.verify.outputs.confirmed == 'true'");
  });
});

describe("the recut workflow's confirmation output", () => {
  it("is written on every path that lets the job continue", () => {
    // Everything after the check is gated on this output, and a skipped step does not fail a job. A path that exits 0
    // without writing it would leave the whole workflow green having done nothing - the shape this work exists to
    // remove - so the count is pinned: a new path that may continue has to add its own line, deliberately.
    expect(workflow.match(/echo "confirmed=true"/g)).toHaveLength(2);
  });
});

describe("the recut workflow's bump comparison", () => {
  it("compares the branch with the commit it forked from, not with main's tip", () => {
    // A Dependabot branch is always behind, and main's package.json moves on its own: against the tip, main's new
    // script or dependency reads as a removal on the branch and every real bump is refused.
    expect(workflow).toContain("base_sha=$(git merge-base FETCH_HEAD HEAD)");
    expect(workflow).not.toContain('git show "FETCH_HEAD:package.json"');
  });
});

describe("the recut workflow's payload fields", () => {
  it("does not read a field the workflow_run payload does not have", () => {
    // The payload carries head_branch, head_sha, event and pull_requests; there is no base_branch, so a guard that
    // reads one silently falls back every time.
    expect(workflow).not.toContain("workflow_run.base_branch");
    expect(workflow).toContain("workflow_run.pull_requests[0].base.ref");
  });

  it("checks out the commit the API check verified, not whatever the branch points at", () => {
    expect(workflow).toContain("ref: ${{ github.event.workflow_run.head_sha || github.event.inputs.branch }}");
  });
});
