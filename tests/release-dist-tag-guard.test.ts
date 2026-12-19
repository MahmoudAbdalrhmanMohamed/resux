// The publish job's release-tag move is guarded twice, and this covers the second guard: the script that refuses to
// lower the tag. The `if:` on the step keeps a re-run, and a dispatch from an older ref, away from it entirely; the
// script covers the case that condition cannot see, a release that landed while this run was waiting on the registry.
// A green run that quietly moved latest backwards is the failure both exist for.

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkTagMove, compareVersions } from "../scripts/guard-release-dist-tag.mjs";

const scriptPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "scripts",
  "guard-release-dist-tag.mjs",
);

function runGuard(args: string[]) {
  return spawnSync(process.execPath, [scriptPath, ...args], { encoding: "utf8" });
}

describe("version precedence", () => {
  it("orders releases by their numbers, not their text", () => {
    expect(compareVersions("1.16.0", "1.15.1")).toBe(1);
    expect(compareVersions("1.15.1", "1.16.0")).toBe(-1);
    expect(compareVersions("2.0.0", "1.99.99")).toBe(1);
    expect(compareVersions("1.15.1", "1.15.1")).toBe(0);
  });

  it("puts a prerelease below the release it leads to", () => {
    expect(compareVersions("1.15.1", "1.15.1-next.1")).toBe(1);
    expect(compareVersions("1.15.1-next.1", "1.15.1")).toBe(-1);
    expect(compareVersions("1.15.1-next.2", "1.15.1-next.1")).toBe(1);
  });

  it("compares numeric prerelease identifiers as numbers", () => {
    // Lexically "10" sorts before "9", which would make next.10 look older than next.9.
    expect(compareVersions("1.15.1-next.10", "1.15.1-next.9")).toBe(1);
  });

  it("ignores build metadata, as semver does", () => {
    expect(compareVersions("1.15.1+build.2", "1.15.1")).toBe(0);
  });

  it("refuses a string it cannot order rather than guessing", () => {
    expect(() => compareVersions("latest", "1.15.1")).toThrow(/not a version/);
  });
});

describe("the release tag is never lowered", () => {
  it("lets the tag move forward", () => {
    const result = checkTagMove({ tag: "latest", version: "1.15.1", entries: [{ name: "resuxjs", current: "1.15.0", tarballStatus: 200 }] });
    expect(result.ok).toBe(true);
    expect(result.lines.join("\n")).toContain("1.15.0");
    expect(result.lines.join("\n")).toContain("may take it");
  });

  it("lets the tag move when it points at the version already", () => {
    const result = checkTagMove({ tag: "latest", version: "1.15.1", entries: [{ name: "resuxjs", current: "1.15.1", tarballStatus: 200 }] });
    expect(result.ok).toBe(true);
    expect(result.lines.join("\n")).toContain("already points at 1.15.1");
  });

  it("lets the tag move when it points at nothing yet", () => {
    const result = checkTagMove({ tag: "latest", version: "1.15.1", entries: [{ name: "resuxjs", current: "", tarballStatus: 200 }] });
    expect(result.ok).toBe(true);
  });

  it("refuses to move the tag backwards, and names both versions", () => {
    const result = checkTagMove({ tag: "latest", version: "1.15.1", entries: [{ name: "resuxjs", current: "1.16.0", tarballStatus: 200 }] });
    expect(result.ok).toBe(false);
    expect(result.refusals.join("\n")).toContain("1.16.0");
    expect(result.refusals.join("\n")).toContain("1.15.1");
  });

  it("refuses when either package would go backwards", () => {
    const result = checkTagMove({
      tag: "latest",
      version: "1.15.1",
      entries: [
        { name: "resuxjs", current: "1.15.0", tarballStatus: 200 },
        { name: "create-resuxjs", current: "1.16.0" },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.refusals).toHaveLength(1);
    expect(result.refusals[0].startsWith("create-resuxjs:")).toBe(true);
    // Both packages move together, so one refusal stops both: the framework package, which was moving forward, is
    // reported as allowed and still does not move.
    expect(result.lines.join("\n")).toContain("resuxjs: latest points at 1.15.0");
  });

  it("refuses to move while a tarball for this version does not serve", () => {
    // The registry serves a version's metadata before its bytes: 1.15.2 was on the registry with staging-1.15.2
    // pointing at it while its tarball answered 404. A move here would put latest on something nobody can install.
    const result = checkTagMove({
      tag: "latest",
      version: "1.15.2",
      entries: [{ name: "resuxjs", current: "1.15.1", tarballStatus: 404 }],
    });
    expect(result.ok).toBe(false);
    expect(result.refusals.join("\n")).toContain("HTTP 404");
  });

  it("refuses when only one of the two packages serves, which is a partial publish", () => {
    // The 1.15.2 shape: the framework published under staging and the run failed before the create package did.
    const result = checkTagMove({
      tag: "latest",
      version: "1.15.2",
      entries: [
        { name: "resuxjs", current: "1.15.1", tarballStatus: 200 },
        { name: "create-resuxjs", current: "1.15.1", tarballStatus: 404 },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.refusals).toHaveLength(1);
    expect(result.refusals[0].startsWith("create-resuxjs:")).toBe(true);
  });

  it("allows the move when both tarballs serve and the move is forward, which is an interrupted run's retry", () => {
    // Both packages published under staging, the run died before the tag moved, and the retry finishes the release.
    const result = checkTagMove({
      tag: "latest",
      version: "1.15.2",
      entries: [
        { name: "resuxjs", current: "1.15.1", tarballStatus: 200 },
        { name: "create-resuxjs", current: "1.15.1", tarballStatus: 200 },
      ],
    });
    expect(result.ok).toBe(true);
  });

  it("treats an unread tag as a failure, not as an empty one", () => {
    // `npm view` failing must not read as "nothing there yet" - that is the shape that waves through the case this
    // guard exists for.
    expect(() => checkTagMove({ tag: "latest", version: "1.15.1", entries: [{ name: "resuxjs", current: undefined, tarballStatus: 200 }] })).toThrow(
      /was not read/,
    );
  });
});

describe("the command the workflow runs", () => {
  it("exits 1 and says why when the tag would be lowered", () => {
    const result = runGuard([
      "--tag", "latest",
      "--version", "1.15.1",
      "--name", "resuxjs",
      "--current", "1.16.0",
      "--create-name", "create-resuxjs",
      "--create-current", "1.16.0",
      "--tarball-status", "200",
      "--create-tarball-status", "200",
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("refusing to move latest");
    expect(result.stderr).toContain("1.16.0");
  });

  it("exits 0 and names the tag it checked when the move is forward", () => {
    const result = runGuard([
      "--tag", "latest",
      "--version", "1.15.1",
      "--name", "resuxjs",
      "--current", "1.15.0",
      "--create-name", "create-resuxjs",
      "--create-current", "1.15.0",
      "--tarball-status", "200",
      "--create-tarball-status", "200",
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("latest may move to 1.15.1");
  });

  it("exits 1 when the create tarball does not serve, and names it", () => {
    const result = runGuard([
      "--tag", "latest",
      "--version", "1.15.2",
      "--name", "resuxjs",
      "--current", "1.15.1",
      "--create-name", "create-resuxjs",
      "--create-current", "1.15.1",
      "--tarball-status", "200",
      "--create-tarball-status", "404",
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("create-resuxjs");
    expect(result.stderr).toContain("HTTP 404");
  });

  it("exits 2 rather than 0 when it was not given the current tag", () => {
    const result = runGuard(["--tag", "latest", "--version", "1.15.1", "--name", "resuxjs"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--current");
  });

  it("exits 2 when a create package name has no current value", () => {
    const result = runGuard([
      "--tag", "latest",
      "--version", "1.15.1",
      "--name", "resuxjs",
      "--current", "1.15.0",
      "--create-name", "create-resuxjs",
    ]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--create-current");
  });
});
