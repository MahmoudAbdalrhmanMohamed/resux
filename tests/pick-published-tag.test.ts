// Which tag a published version sits on, read from the registry rather than guessed from a step's conditions.
//
// A release publishes under `staging-<version>` and moves the release tag only once every tarball serves, so the same
// version can legitimately be found on either. The retry case is the one that broke: 1.15.2 published the framework
// under staging, failed before the create package, and a retry that asked "did this run publish it?" answered no and
// verified the release tag the failed run had never moved.

import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { describeTags, pickPublishedTag } from "../scripts/pick-published-tag.mjs";

const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "pick-published-tag.mjs");

function runPick(args: string[]) {
  return spawnSync(process.execPath, [scriptPath, ...args], { encoding: "utf8" });
}

describe("the tag that points at a version", () => {
  it("prefers the staging tag a release creates first", () => {
    expect(pickPublishedTag({ version: "1.15.2", tags: { latest: "1.15.1", "staging-1.15.2": "1.15.2" } })).toBe(
      "staging-1.15.2",
    );
  });

  it("falls back to the release tag when the staging tag is gone or was never created", () => {
    // A version published before the staging tags existed, and a version whose release already completed.
    expect(pickPublishedTag({ version: "1.15.1", tags: { latest: "1.15.1" } })).toBe("latest");
    expect(pickPublishedTag({ version: "1.15.2", tags: { latest: "1.15.2", "staging-1.15.2": "1.15.2" } })).toBe(
      "staging-1.15.2",
    );
  });

  it("returns nothing when no tag points at the version", () => {
    expect(pickPublishedTag({ version: "1.15.2", tags: { latest: "1.15.1", next: "1.14.0" } })).toBeNull();
    expect(pickPublishedTag({ version: "1.15.2", tags: {} })).toBeNull();
  });

  it("refuses a document it could not read instead of reporting no tag", () => {
    expect(() => pickPublishedTag({ version: "1.15.2", tags: undefined })).toThrow(/was not read/);
  });

  it("says what the tags actually point at when it finds none", () => {
    const reason = describeTags({ version: "1.15.2", tags: { latest: "1.15.1", "staging-1.15.2": "1.15.1" } });
    expect(reason).toContain("latest=1.15.1");
    expect(reason).toContain("staging-1.15.2=1.15.1");
    expect(reason).toContain("none of them points at 1.15.2");
    expect(describeTags({ version: "1.15.2", tags: {} })).toContain("no dist-tags point anywhere");
  });
});

describe("the command the verify steps run", () => {
  it("prints the staging tag for the retry shape that broke", () => {
    const result = runPick([
      "--name", "resuxjs",
      "--version", "1.15.2",
      "--tag", "latest",
      "--tags-json", JSON.stringify({ latest: "1.15.1", "staging-1.15.2": "1.15.2" }),
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("staging-1.15.2");
  });

  it("prints the release tag for a version published before staging tags existed", () => {
    const result = runPick([
      "--name", "resuxjs",
      "--version", "1.15.1",
      "--tag", "latest",
      "--tags-json", JSON.stringify({ latest: "1.15.1" }),
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("latest");
  });

  it("exits 1 and prints nothing on stdout when no tag points at the version", () => {
    const result = runPick([
      "--name", "resuxjs",
      "--version", "1.15.2",
      "--tag", "latest",
      "--tags-json", JSON.stringify({ latest: "1.15.1" }),
    ]);
    expect(result.status).toBe(1);
    expect(result.stdout.trim()).toBe("");
    expect(result.stderr).toContain("none of them points at 1.15.2");
  });

  it("exits 2 on a document it cannot parse", () => {
    const result = runPick(["--name", "resuxjs", "--version", "1.15.2", "--tags-json", "not json"]);
    expect(result.status).toBe(2);
  });
  it("waits long enough for a tag the registry is slow to list", async () => {
    // 1.16.0: the framework published, and the registry took four minutes and seven seconds to list the version the
    // publish had already landed. The lookup waited eight attempts thirty seconds apart - four minutes - and failed a
    // release that was half published. This is that shape: the tag appears on the ninth poll.
    const version = "1.16.0";
    const slow = await serveTagsAppearingOnPoll(9, version);
    try {
      const oldBudget = await runPickAsync([
        "--name", "resuxjs",
        "--version", version,
        "--registry", slow.registry,
        "--attempts", "8",
        "--delay-ms", "10",
      ]);
      expect(oldBudget.status, "eight attempts cannot reach the ninth poll").toBe(1);
      expect(oldBudget.stdout.trim()).toBe("");
    } finally {
      await slow.close();
    }

    const slowForTheNewBudget = await serveTagsAppearingOnPoll(9, version);
    try {
      const newBudget = await runPickAsync([
        "--name", "resuxjs",
        "--version", version,
        "--registry", slowForTheNewBudget.registry,
        "--attempts", "24",
        "--delay-ms", "10",
      ]);
      expect(newBudget.status).toBe(0);
      expect(newBudget.stdout.trim()).toBe(`staging-${version}`);
    } finally {
      await slowForTheNewBudget.close();
    }
  });
});

// A registry that lists the version from its `appearsOn` poll onwards, and answers "not yet" before that.
async function serveTagsAppearingOnPoll(appearsOn: number, version: string) {
  let polls = 0;
  const server = http.createServer((_request, response) => {
    polls += 1;
    const tags = polls >= appearsOn ? { [`staging-${version}`]: version } : { latest: "1.15.3" };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(tags));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    registry: `http://127.0.0.1:${port}`,
    polls: () => polls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function runPickAsync(args: string[]) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [scriptPath, ...args], { encoding: "utf8" });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}
