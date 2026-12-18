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

  it("is reported by the CLI as its own sentence, not as a halal rejection", async () => {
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
    // "[resux-halal-core]" prefix: the halal layer rethrows it, and the CLI reports it as a condition it can explain.
    await expect(runResuxCli(["halal", "check", "--bogus-option"])).resolves.toBeUndefined();

    const text = errors.join("\n");
    expect(text).toContain('Unknown option "--bogus-option"');
    // The halal layer did not claim it, and it did not choose an exit code on the halal layer's behalf: the CLI's own
    // reporter did.
    expect(text).not.toContain("[resux-halal-core]");
    expect(codes).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
});
