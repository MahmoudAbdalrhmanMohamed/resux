import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import { foldDerivedStrings } from "../src/halal-core/scanner/foldConstants.js";
import { scanContentFiles } from "../src/halal-core/scanner/scanContent.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
  }
});

function scanProjectFile(name: string, source: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "halal-fold-"));
  dirs.push(root);
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, source);
  const results = scanContentFiles(root, root);
  return evaluateRules(
    {
      routes: [],
      pages: [],
      components: [],
      metadata: {},
      envNames: [],
      dependencies: {},
      i18nWords: [],
      contentTexts: results,
      endpoints: [],
    },
    { projectName: "fold-test" },
  );
}

describe("halal constant folding", () => {
  it.each([
    ["template expression", 'const x = `ca${"si"}no`'],
    ["string concatenation", 'const x = "ca" + "si" + "no"'],
    ["const variables", 'const a = "ca"; const b = "si"; const w = a + b + "no"; render(w)'],
    ["atob", 'render(atob("Y2FzaW5v"))'],
    ["Buffer base64", 'render(Buffer.from("Y2FzaW5v", "base64").toString())'],
    ["Buffer hex", 'render(Buffer.from("636173696e6f", "hex").toString("utf8"))'],
    ["fromCharCode", "render(String.fromCharCode(99, 97, 115, 105, 110, 111))"],
    ["fromCharCode with spread", "render(String.fromCharCode(...[99, 97, 115, 105, 110, 111]))"],
    ["fromCharCode with map", "render([99, 97, 115, 105, 110, 111].map((c) => String.fromCharCode(c)).join(''))"],
    ["char code arithmetic", "render(String.fromCharCode(98 + 1, 90 + 7, 115, 105, 110, 111))"],
    ["reversed string", 'render("onisac".split("").reverse().join(""))'],
    ["reversed array", 'render(["o", "n", "i", "s", "a", "c"].reverse().join(""))'],
    ["replace string", 'render("cXsino".replace("X", "a"))'],
    ["replace regex", 'render("cXsino".replace(/X/g, "a"))'],
    ["slice and case", 'render("CASINO-x".slice(0, 6).toLowerCase())'],
    ["decodeURIComponent", 'render(decodeURIComponent("ca%73ino"))'],
  ])("blocks %s", (_name, code) => {
    expect(scanProjectFile("src/a.ts", code).status).toBe("blocked");
  });

  it("folds expressions in Vue script and template", () => {
    expect(
      scanProjectFile("pages/index.vue", '<script setup lang="ts">const w = atob("Y2FzaW5v")</script><template><p>{{ w }}</p></template>').status,
    ).toBe("blocked");
    expect(scanProjectFile("pages/b.vue", "<template><p>{{ 'ca' + 'sino' }}</p></template>").status).toBe("blocked");
  });

  it("only returns derived strings, never plain literals", () => {
    expect(foldDerivedStrings("a.ts", 'const x = "hello"; const y = "wor" + "ld"')).toEqual(["world"]);
  });

  it("does not fold values that only exist at run time", () => {
    expect(foldDerivedStrings("a.ts", "const w = process.env.WORD; render(w + 'x')")).toEqual([]);
    expect(foldDerivedStrings("a.ts", "render(unknownFn('ca') + 'sino')")).toEqual([]);
    expect(foldDerivedStrings("a.ts", 'let a = "ca"; render(a + "sino")')).toEqual([]);
  });

  it("skips a const name declared twice", () => {
    expect(foldDerivedStrings("a.ts", 'const a = "ca"; { const a = "zz"; render(a + "sino") }')).toEqual([]);
  });

  it("allows benign code that builds strings", () => {
    expect(
      scanProjectFile(
        "src/a.ts",
        'const greeting = "hello" + " " + "world"; const data = atob("aGVsbG8="); const s = String.fromCharCode(72, 105); const t = `${greeting}!`.toUpperCase()',
      ).status,
    ).toBe("allowed");
  });

  it("stays bounded on hostile input", () => {
    const started = Date.now();
    expect(foldDerivedStrings("a.ts", 'render("x".repeat(1000000000))')).toEqual([]);
    expect(foldDerivedStrings("a.ts", `render(${"'a' + ".repeat(20000)}'b')`).length).toBeLessThanOrEqual(1);
    expect(foldDerivedStrings("a.ts", "render(" + "(".repeat(5000) + "'a'" + ")".repeat(5000) + ")")).toEqual([]);
    expect(foldDerivedStrings("a.ts", 'render("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!".replace(/(a+)+$/, "x"))')).toEqual([]);
    expect(foldDerivedStrings("a.ts", 'const a = "xxxxxxxxxxxxxxxxxxxx"; render(a.repeat(100000))')).toEqual([]);
    expect(foldDerivedStrings("a.ts", "this is not ( valid typescript ".repeat(10))).toEqual([]);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("ignores unsupported file types and oversize source", () => {
    expect(foldDerivedStrings("a.css", 'a { content: "ca" + "sino" }')).toEqual([]);
    expect(foldDerivedStrings("a.ts", `const x = "a" + "b"; ${" ".repeat(2_100_000)}`)).toEqual([]);
  });
});
