import { afterEach, describe, expect, it, vi } from "vitest";
import { runResuxCli } from "../src/cli.ts";

// The halal branch catches what its own dispatch throws so a rejected policy prints as one red line instead of a Node
// stack trace. The guard that decides this is the message prefix: a rejection the halal layer wrote starts with
// "[resux-halal-core]" and is an answer; anything else is a real failure and has to keep its stack trace, or a crash
// becomes one line of text with the evidence thrown away. Forcing the guard to match everything leaves the other halal
// CLI tests green, which is why this case exists on its own.
describe("a halal command failure that is not a halal rejection", () => {
  afterEach(() => {
    process.exitCode = 0;
    vi.restoreAllMocks();
  });

  it("rethrows with its stack intact instead of printing it as a halal message", async () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
    const codes: number[] = [];
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      codes.push(code ?? 0);
      throw new Error(`exit ${code ?? 0}`);
    }) as never);

    // An unknown option is thrown by the CLI's own option reader, not by the halal layer, so it carries no
    // "[resux-halal-core]" prefix.
    const failure = await runResuxCli(["halal", "check", "--bogus-option"]).then(
      () => null,
      (error: unknown) => error as Error,
    );

    expect(failure).toBeInstanceOf(Error);
    expect(failure?.message).toContain('Unknown option "--bogus-option"');
    // The stack is what a real failure is reported with, and the halal path must not consume it.
    expect(failure?.stack).toBeTruthy();
    expect(String(failure?.stack)).toContain("cli");
    // Nothing was printed as a halal rejection, and no exit code was chosen on its behalf.
    expect(errors.join("\n")).not.toContain("[resux-halal-core]");
    expect(codes).toEqual([]);
  });
});
