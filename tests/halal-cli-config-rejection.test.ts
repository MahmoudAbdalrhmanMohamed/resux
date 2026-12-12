import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runResuxCli } from "../src/cli.ts";

// `resux halal check` on a policy the validator rejects used to leave runHalalCheck through an unhandled rejection, so
// the terminal showed a Node stack trace with the validator's sentence buried in it. The validator's message is the
// whole answer - which field, why it cannot be set, what to use instead - and it is the same message the build guard
// prints before it stops. These cases hold the CLI to that shape: the message, one exit code, no stack.
const roots: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function projectWithHalalConfig(source: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-halal-cli-config-"));
  roots.push(root);
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "config-rejection", private: true, type: "module" }),
  );
  await writeFile(path.join(root, "resux.halal.config.ts"), source);
  return root;
}

function captureOutput() {
  const errors: string[] = [];
  const logs: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
  const codes: number[] = [];
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    codes.push(code ?? 0);
    throw new Error(`exit ${code ?? 0}`);
  }) as never);
  return { errors, logs, codes };
}

describe("a halal policy the validator rejects", () => {
  it("prints the rejection and exits 1 without a stack trace", async () => {
    const root = await projectWithHalalConfig(
      "export default { halalAI: { enabled: false } };\n",
    );
    const { errors, codes } = captureOutput();

    await expect(runResuxCli(["halal", "check", root])).rejects.toThrow(/^exit 1$/);

    const text = errors.join("\n");
    expect(codes).toEqual([1]);
    expect(text).toContain('"halalAI.enabled" cannot be set to false');
    // The sentence the validator wrote is the whole answer. A stack frame is not one.
    expect(text).not.toMatch(/^\s+at /m);
    expect(text).not.toContain("node:internal");
  }, 30_000);

  it("answers the same way for verify-review", async () => {
    const root = await projectWithHalalConfig(
      "export default { additionalBlockedCategories: ['gambling'] };\n",
    );
    const { errors, codes } = captureOutput();

    await expect(runResuxCli(["halal", "verify-review", root])).rejects.toThrow(/^exit 1$/);

    const text = errors.join("\n");
    expect(codes).toEqual([1]);
    expect(text).toContain('Unsupported configuration field "additionalBlockedCategories"');
    expect(text).not.toMatch(/^\s+at /m);
  }, 30_000);
});
