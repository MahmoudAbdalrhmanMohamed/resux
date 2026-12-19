import { afterEach, describe, expect, it, vi } from "vitest";
import { runResuxCli } from "../src/cli.ts";

// `resux halal --help` printed the generic CLI help, which named no halal command, while the docs page for the CLI
// listed five of them. A developer reading help for the command they are about to run got a page that never mentioned
// it. These cases hold the help text to the five subcommands the CLI actually dispatches.
const SUBCOMMANDS = ["check", "report", "explain", "submit-review", "verify-review"];

afterEach(() => {
  vi.restoreAllMocks();
});

function helpText(args: string[]): Promise<string> {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => {
    lines.push(values.map(String).join(" "));
  });
  return runResuxCli(args).then(() => lines.join("\n"));
}

describe("resux halal --help", () => {
  it("lists every subcommand the CLI dispatches", async () => {
    const text = await helpText(["halal", "--help"]);

    for (const subcommand of SUBCOMMANDS) {
      expect(text).toContain(`resux halal ${subcommand}`);
    }
    // The generic help is what it used to print, and it lists none of them.
    expect(text).not.toContain("resux dev [app-root]");
  });

  it("answers to -h the same way", async () => {
    const text = await helpText(["halal", "-h"]);
    expect(text).toContain("resux halal verify-review");
  });

  it("names halal in the top-level help, so the subcommands are reachable from it", async () => {
    const text = await helpText(["--help"]);
    expect(text).toContain("resux halal <command>");
    expect(text).toMatch(/^ {2}halal\s+Check a project against Halal Core/m);
  });

  it("scopes --no-security-headers to the framework's own defaults", async () => {
    // The flag reads as absolute, but it only stops the framework's defaults: the default template's resux:security
    // module sets the same five headers, so a project that follows the flag alone still ships them. The help has to say
    // so, or the flag is trusted for something it does not do.
    const text = await helpText(["--help"]);
    expect(text).toContain("Stop serving the framework's default security headers");
    expect(text).toContain("headers an app module or the");
  });
});
