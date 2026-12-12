import { describe, expect, it } from "vitest";
import { describeNitroBuildExit } from "../src/cli.ts";

// "Nitro build exited with code unknown" came from a build killed by a signal (an out-of-memory kill is SIGKILL), which
// has no exit code. The message gave no signal and no cause.

describe("describeNitroBuildExit", () => {
  it("names the signal and the usual cause for a killed build", () => {
    const message = describeNitroBuildExit(null, "SIGKILL");
    expect(message).toContain("SIGKILL");
    expect(message).toContain("memory");
    expect(message).not.toContain("unknown");
  });

  it("says an interrupted build was interrupted", () => {
    expect(describeNitroBuildExit(null, "SIGINT")).toContain("interrupted");
  });

  it("gives the exit code and points at Nitro's own output for an ordinary failure", () => {
    const message = describeNitroBuildExit(1, null);
    expect(message).toContain("exit code 1");
    expect(message).toContain("printed above");
  });
});
