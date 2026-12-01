import { describe, expect, it } from "vitest";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import { decodeEscapes, stripMarkupSplits } from "../src/halal-core/rules/scanVariants.js";

function scan(text: string) {
  return evaluateRules(
    {
      routes: [],
      pages: [],
      components: [],
      metadata: {},
      envNames: [],
      dependencies: {},
      i18nWords: [],
      contentTexts: [{ file: "src/pages/index.vue", text }],
      endpoints: [],
    },
    { projectName: "escape-test" },
  );
}

describe("halal scanner escapes and markup splits", () => {
  it("decodes JS, CSS and URL escapes", () => {
    expect(decodeEscapes("\\u0063\\u0061sino")).toBe("casino");
    expect(decodeEscapes("\\u{63}asino")).toBe("casino");
    expect(decodeEscapes("\\x63\\x61sino")).toBe("casino");
    expect(decodeEscapes("\\63 asino")).toBe("casino");
    expect(decodeEscapes("ca%73ino")).toBe("casino");
  });

  it("leaves invalid and ordinary sequences alone", () => {
    expect(decodeEscapes("\\u{110000} \\uZZZZ 100% sure")).toBe("\\u{110000} \\uZZZZ 100% sure");
  });

  it("removes comments and inline tags between letters only", () => {
    expect(stripMarkupSplits("ca<!-- x -->sino")).toBe("casino");
    expect(stripMarkupSplits("ca<span class=\"a\"></span>sino")).toBe("casino");
    expect(stripMarkupSplits("<p>one</p> <p>two</p>")).toBe("<p>one</p> <p>two</p>");
  });

  it.each([
    ["JS unicode escape", 'const x = "\\u0063\\u0061sino online"'],
    ["JS hex escape", 'const x = "\\x63\\x61sino online"'],
    ["CSS escape", '.a::after { content: "\\63 asino online" }'],
    ["HTML comment split", "online ca<!-- -->sino"],
    ["HTML tag split", "online ca<span></span>sino"],
    ["URL encoding", "online ca%73ino"],
  ])("still blocks %s", (_name, text) => {
    expect(scan(text).status).toBe("blocked");
  });

  it("does not block ordinary pages", () => {
    expect(scan("<p>Hello</p><!-- note --><span>\\u2022 item</span> 50%25 off ok").status).toBe("allowed");
  });
});
