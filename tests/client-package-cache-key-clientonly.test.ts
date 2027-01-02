import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "../src/runtime/index.js";

// The cache key has to be the same string on both sides, or the same package is cached twice and the server's entry is
// never the one the browser asks for. The server's packageCacheKey reads `options.clientOnly === true`; the client read
// a truthy value, so `clientOnly: 1` put the package under ::clientOnly:: in the browser and ::ssr:: on the server.

function extractFunction(source: string, name: string): string {
  const start = source.indexOf("function " + name + "(");
  if (start < 0) throw new Error("missing function " + name);
  // Close the parameter list first: a default object literal (`options = {}`) would otherwise be taken for the body.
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

const packageCacheKey = new Function(
  [
    extractFunction(source, "compareCodeUnits"),
    extractFunction(source, "normalizePackageCssInput"),
    extractFunction(source, "normalizePackageMode"),
    extractFunction(source, "packageCacheKey"),
    "return packageCacheKey;",
  ].join("\n"),
)() as (name: string, options: Record<string, unknown>) => string;

describe("client: packageCacheKey reads clientOnly the way the server does", () => {
  it("treats a truthy non-boolean clientOnly as no mode at all", () => {
    // The server builds "pkg::ssr::1::::" for this input, because `1 === true` is false.
    expect(packageCacheKey("pkg", { clientOnly: 1 })).toBe("pkg::ssr::1::::");
  });

  it("still reads a real boolean clientOnly", () => {
    expect(packageCacheKey("pkg", { clientOnly: true })).toBe("pkg::clientOnly::1::::");
  });

  it("keys a non-string exportName the way the server does", () => {
    // The server interpolates whatever it is given: `options.exportName ?? ""` with 5 produces ::5::.
    expect(packageCacheKey("pkg", { exportName: 5 })).toBe("pkg::ssr::1::5::");
  });

  it("keeps an explicit mode ahead of the flag, as both sides do", () => {
    expect(packageCacheKey("pkg", { clientOnly: true, mode: "serverOnly" })).toBe("pkg::serverOnly::1::::");
  });
});
