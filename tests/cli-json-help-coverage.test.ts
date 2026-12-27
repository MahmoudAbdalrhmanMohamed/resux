import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runResuxCli } from "../src/cli.ts";

// `resux --help` printed `--json  Print JSON output for inspect`, but the same flag switches `resux check` to JSON
// output. Someone reading the option line had no reason to try it on check, and the flag read as if it belonged to
// inspect alone. These cases hold the line to the commands the CLI actually reads the flag in: the list is taken from
// src/cli.ts rather than kept here by hand, so a third command that starts honouring --json fails this test until the
// help names it too.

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

function jsonOptionLine(help: string): string {
  const match = help.match(/^ {2}--json\s+\S.*$/m);
  if (!match) {
    throw new Error("the help prints no --json option line");
  }
  return match[0];
}

// The command branches are the `command === "name"` arms of the CLI's dispatch. A branch that reads cliOptions.json is
// a command whose output --json changes.
async function commandsReadingJsonFlag(): Promise<string[]> {
  const source = await readFile(new URL("../src/cli.ts", import.meta.url), "utf8");
  const branches = [...source.matchAll(/command === "([a-z-]+)"/g)].map((match) => ({
    index: match.index ?? 0,
    name: match[1],
  }));
  const names = new Set<string>();
  branches.forEach((branch, position) => {
    const end = position + 1 < branches.length ? branches[position + 1].index : source.length;
    if (source.slice(branch.index, end).includes("cliOptions.json")) {
      names.add(branch.name);
    }
  });
  return [...names];
}

describe("the --json option line", () => {
  it("names every command the CLI reads the flag in", async () => {
    const line = jsonOptionLine(await helpText(["--help"]));
    const commands = await commandsReadingJsonFlag();

    // A flag that belongs to one command needs no line like this; if the source stops reading it in more than one
    // place, this test has nothing to guard and should say so rather than pass.
    expect(commands.length).toBeGreaterThan(1);
    for (const command of commands) {
      expect(line, `the --json line names ${command}`).toContain(command);
    }
  });

  it("points only at commands the help advertises", async () => {
    const help = await helpText(["--help"]);
    const line = jsonOptionLine(help);
    const commands = await commandsReadingJsonFlag();

    for (const command of commands) {
      expect(line).toContain(command);
      // The command table is the list of what `resux <command>` accepts, so a name the flag points at has to appear
      // there. This is what fails when help names a command that was renamed or never existed.
      expect(help).toMatch(new RegExp(`^ {2}${command}\\s{2,}\\S`, "m"));
    }
  });
});
