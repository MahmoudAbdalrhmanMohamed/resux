import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const HANDLER_PREFIX = /prefix: `import \{ ([^}]+) \} from "resuxjs\/runtime";\\n`,\s*userImports: \{ outDir, cacheBust, supportDir: "handlers" \}/;

async function declaredGlobals(): Promise<Set<string>> {
  const source = await readFile(path.join(process.cwd(), "src", "globals.ts"), "utf8");
  return new Set([...source.matchAll(/^\s{2}const (\w+):/gm)].map((match) => match[1] as string));
}

async function injectedIntoHandlers(): Promise<string[]> {
  const source = await readFile(path.join(process.cwd(), "src", "compiler", "index.ts"), "utf8");
  const match = HANDLER_PREFIX.exec(source);
  expect(match).not.toBeNull();
  return (match?.[1] ?? "").split(",").map((name) => name.trim());
}

describe("server globals match what the handler runtime injects", () => {
  it("declares every helper that server handlers get without an import", async () => {
    const declared = await declaredGlobals();
    for (const name of await injectedIntoHandlers()) {
      expect(declared.has(name), `${name} is injected into handlers but not declared`).toBe(true);
    }
  });

  it("does not declare h3 helpers the resux runtime cannot honor", async () => {
    const declared = await declaredGlobals();
    for (const name of [
      "getRouterParams",
      "readRawBody",
      "readFormData",
      "getRequestHeader",
      "getRequestHeaders",
      "getMethod",
      "getRequestURL",
      "appendHeader",
      "sendRedirect",
      "defineNitroPlugin",
    ]) {
      expect(declared.has(name), `${name} is declared but handlers do not receive it`).toBe(false);
    }
    // getRouterParam and setResponseStatus used to be on that list, because handlers did not receive them. They
    // are Resux-native now, so the rule inverts for those two: each is allowed in globals.ts only because handlers
    // really are given it, which is asserted here rather than assumed.
    const injected = await injectedIntoHandlers();
    for (const name of ["getRouterParam", "setResponseStatus"]) {
      expect(injected, `${name} must be injected into handlers before globals.ts may declare it`).toContain(name);
      expect(declared.has(name), `${name} is injected into handlers but not declared`).toBe(true);
    }
  });
});
