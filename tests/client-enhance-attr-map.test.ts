import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "../src/runtime/index.js";

// A ClientEnhance prop becomes a data attribute through one map. The client used to carry its own hand-copied list of
// six pairs while the server read CLIENT_ENHANCE_ATTR_MAP, so a seventh entry added server-side would silently not apply
// in the browser - the attribute would keep its prop name and the enhancement would never see it.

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

describe("client: ClientEnhance attributes come from the server's map", () => {
  it("carries the map into the client source", () => {
    const match = /const CLIENT_ENHANCE_ATTR_MAP=(\{[^}]*\});/.exec(source);
    expect(match, "the client source should define CLIENT_ENHANCE_ATTR_MAP").not.toBeNull();
    expect(JSON.parse(match![1])).toEqual({
      options: "data-resux-options",
      name: "data-resux-enhancement",
      trigger: "data-resux-trigger",
      mode: "data-resux-mode",
      noCls: "data-resux-no-cls",
      demo: "data-resux-demo",
    });
  });

  it("maps a ClientEnhance prop through that map and passes anything else through", () => {
    const mapSource = /const CLIENT_ENHANCE_ATTR_MAP=(\{[^}]*\});/.exec(source)![0];
    const nativeAttributeName = new Function(
      [
        mapSource,
        "const RESUX_ACTIVE_LINK_ATTRIBUTE = 'data-resux-active';",
        extractFunction(source, "nativeAttributeName"),
        "return nativeAttributeName;",
      ].join("\n"),
    )() as (node: { tag: string }, name: string) => string;

    expect(nativeAttributeName({ tag: "ClientEnhance" }, "demo")).toBe("data-resux-demo");
    expect(nativeAttributeName({ tag: "ResuxClientEnhance" }, "trigger")).toBe("data-resux-trigger");
    expect(nativeAttributeName({ tag: "ClientEnhance" }, "class")).toBe("class");
    expect(nativeAttributeName({ tag: "ResuxLink" }, "to")).toBe("href");
    expect(nativeAttributeName({ tag: "div" }, "key")).toBe("key");
  });
});
