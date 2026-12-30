import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

// The packed probe is evidence only if it runs and reports. This runs the checked-in harness end to end, from the
// repository root, and reads its output: it packs the framework, unpacks the tarball with the harness's own reader,
// loads the client runtime from that copy and asserts the three mount cases there. A failure here means the proof the
// review relies on has stopped being reproducible, whether the cause is the runtime, the packer or the reader.

const run = promisify(execFile);
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

describe("packed tarball probe", () => {
  it("loads the shipped runtime and passes the three mount cases", async () => {
    const { stdout } = await run(process.execPath, ["scripts/probe-packed-client.mjs"], {
      cwd: repoRoot,
      maxBuffer: 16 * 1024 * 1024,
      timeout: 300_000,
    });
    expect(stdout).toMatch(/loaded client runtime source from the packed package: \d+ B/);
    expect(stdout).toMatch(/PASS .*remount.*setups=1/);
    expect(stdout).toMatch(/PASS .*failure-refresh.*setups=2/);
    expect(stdout).toMatch(/PASS .*failure-refresh.*shown=5/);
    expect(stdout).toMatch(/PASS .*slot-parent.*parentSetups=1/);
    expect(stdout).toMatch(/all assertions passed against the packed tarball/);
  }, 300_000);
});
