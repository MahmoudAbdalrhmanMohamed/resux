import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "../src/runtime/index.js";

// The server's resolvePackageMode lets a configured mode win only when the value is truthy, so an empty-string entry
// falls through to the serverOnly and clientOnly lists. The client tested for the key's presence instead, returned
// "ssr", and a package the server resolves as serverOnly ran in the browser.

function extractFunction(source: string, name: string): string {
  const start = source.indexOf("function " + name + "(");
  if (start < 0) throw new Error("missing function " + name);
  let parens = 0;
  let cursor = start + "function ".length + name.length;
  for (; cursor < source.length; cursor += 1) {
    if (source[cursor] === "(") parens += 1;
    else if (source[cursor] === ")") {
      parens -= 1;
      if (parens === 0) break;
    }
  }
  let depth = 0;
  for (let index = source.indexOf("{", cursor); index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error("unbalanced function " + name);
}

const source = getClientRuntimeSource();

const resolvePackageMode = new Function(
  [
    "const resuxPackageModes = null;",
    extractFunction(source, "normalizePackageMode"),
    extractFunction(source, "resolvePackageMode"),
    "return resolvePackageMode;",
  ].join("\n"),
)() as (name: string, options: Record<string, unknown>, config: Record<string, unknown>) => string;

describe("client: resolvePackageMode reads a configured mode the way the server does", () => {
  it("lets an empty-string mode entry fall through to the serverOnly list", () => {
    expect(resolvePackageMode("pkg", {}, { mode: { pkg: "" }, serverOnly: ["pkg"] })).toBe("serverOnly");
  });

  it("still honours a mode entry that names a mode", () => {
    expect(resolvePackageMode("pkg", {}, { mode: { pkg: "clientOnly" } })).toBe("clientOnly");
  });

  it("keeps the call's own mode ahead of the config", () => {
    expect(resolvePackageMode("pkg", { mode: "clientOnly" }, { mode: { pkg: "serverOnly" } })).toBe("clientOnly");
  });
});
