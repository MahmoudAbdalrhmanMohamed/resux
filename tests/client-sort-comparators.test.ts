import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";
import { clientRuntimePart02 } from "../src/runtime/client-source/part-02.js";
import { clientRuntimePart03 } from "../src/runtime/client-source/part-03.js";
import { clientRuntimePart07 } from "../src/runtime/client-source/part-07.js";
import { clientRuntimeRender } from "../src/runtime/client-source/part-render.js";

// Three client-runtime sorts order strings to make a stable value: a serialized child's props, an image
// signature's extra modifiers, and a package cache key's CSS list. All three need code-unit order and
// must not become localeCompare, which would make those values depend on the host's ICU data.
//
// The last case is the one that would catch a later "localeCompare reads better" change: it calls the real
// image signature builder with two extra modifiers whose code-unit order (B before a) is the opposite of
// their locale order (a before B), so the signature text itself changes if the comparator does.
describe("client runtime sorts", () => {
  it("states the comparator at each site", () => {
    expect(clientRuntimeRender).toContain("Object.keys(value).sort(compareCodeUnits)");
    expect(clientRuntimePart03).toContain(".sort(compareCodeUnits);");
    expect(clientRuntimePart02).toContain('normalizePackageCssInput(options.css).sort(compareCodeUnits).join(",")');
  });

  it("leaves no bare sort of strings in the client runtime", () => {
    for (const [name, source] of [
      ["part-02", clientRuntimePart02],
      ["part-03", clientRuntimePart03],
      ["part-07", clientRuntimePart07],
      ["part-render", clientRuntimeRender],
    ] as const) {
      expect(source, name).not.toMatch(/\.sort\(\)/);
    }
  });

  it("compares by code unit, not locale", () => {
    expect(clientRuntimePart02).toContain("function compareCodeUnits(a, b) {");
    expect(clientRuntimePart02).toContain("if (a < b) return -1;");
    expect(clientRuntimePart02).toContain("if (a > b) return 1;");
  });

  it("orders image modifiers by code unit, which is not locale order", async () => {
    const results = await runClientEngineProbe(`
      const signature = createClientImageTransformSignature("/hero.png", undefined, undefined, { B: "2", a: "1" });
      t("code-unit order", signature === "src=/hero.png&B=2&a=1", signature);
      t("not locale order", signature !== "src=/hero.png&a=1&B=2", signature);
    `);
    expectAllPass(results);
  });

  it("holds in the shipped client text, not only in the parts", () => {
    const shipped = getClientRuntimeSource();
    expect(shipped).toContain("function compareCodeUnits(a, b)");
    expect(shipped).toContain("Object.keys(value).sort(compareCodeUnits)");
    expect(shipped).not.toMatch(/\.sort\(\)/);
  });
});
