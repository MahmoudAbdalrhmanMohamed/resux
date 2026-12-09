import { describe, expect, it } from "vitest";
import { runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A false value means two different things depending on the attribute. For a real boolean attribute it means absent;
// for every other attribute it is the string "false", which is a value the page wrote on purpose. aria-expanded is the
// case that surfaced this: the server renders aria-expanded="false", and the first client patch removed it, so the
// button lost the attribute the server had already sent.

function probe(body: string) {
  return runClientEngineProbe(`
    document.body.innerHTML = '<button id="b" aria-expanded="false" aria-pressed="true" aria-checked="false" aria-hidden="false" aria-selected="false" aria-current="false" disabled="true" hidden="true" title="t"'
      + ' data-rx-attr-b1="s0:b1" data-rx-attr-b2="s0:b2" data-rx-attr-b3="s0:b3" data-rx-attr-b4="s0:b4"'
      + ' data-rx-attr-b5="s0:b5" data-rx-attr-b6="s0:b6" data-rx-attr-b7="s0:b7" data-rx-attr-b8="s0:b8">x</button>';
    const el = () => document.getElementById("b");
    const scope = "s0";
    ${body}
  `);
}

const failures = (out: Array<{ name: string; pass: boolean; detail: string }>) =>
  out.filter((x) => !x.pass).map((x) => x.name + " :: " + x.detail);

describe("a false attribute value", () => {
  it("is written as the string for aria attributes, and removes a boolean one", async () => {
    const out = await probe(`
      applyPatches(scope, [
        { type: "attr", id: "b1", attr: "aria-expanded", value: "false" },
        { type: "attr", id: "b2", attr: "aria-pressed", value: "false" },
        { type: "attr", id: "b3", attr: "aria-checked", value: "false" },
        { type: "attr", id: "b4", attr: "aria-hidden", value: "false" },
        { type: "attr", id: "b5", attr: "aria-selected", value: "false" },
        { type: "attr", id: "b6", attr: "aria-current", value: "false" },
        { type: "attr", id: "b7", attr: "disabled", value: "false" },
        { type: "attr", id: "b8", attr: "hidden", value: "false" }
      ]);
      t("aria-expanded stays", el().getAttribute("aria-expanded") === "false", el().outerHTML);
      t("aria-pressed is false", el().getAttribute("aria-pressed") === "false", el().outerHTML);
      t("aria-checked is false", el().getAttribute("aria-checked") === "false", el().outerHTML);
      t("aria-hidden is false", el().getAttribute("aria-hidden") === "false", el().outerHTML);
      t("aria-selected is false", el().getAttribute("aria-selected") === "false", el().outerHTML);
      t("aria-current is false", el().getAttribute("aria-current") === "false", el().outerHTML);
      t("disabled is gone", !el().hasAttribute("disabled"), el().outerHTML);
      t("hidden is gone", !el().hasAttribute("hidden"), el().outerHTML);`);
    expect(failures(out)).toEqual([]);
  }, 60000);

  it("keeps aria-expanded through a close then open, in the place it was written", async () => {
    const out = await probe(`
      applyPatches(scope, [{ type: "attr", id: "b1", attr: "aria-expanded", value: "false" }]);
      applyPatches(scope, [{ type: "attr", id: "b1", attr: "aria-expanded", value: "true" }]);
      applyPatches(scope, [{ type: "attr", id: "b1", attr: "aria-expanded", value: "false" }]);
      t("still false, not missing", el().getAttribute("aria-expanded") === "false", el().outerHTML);
      t("only one occurrence", (el().outerHTML.match(/aria-expanded/g) || []).length === 1, el().outerHTML);
      t("still first", el().outerHTML.indexOf("aria-expanded") < el().outerHTML.indexOf("aria-pressed"), el().outerHTML);`);
    expect(failures(out)).toEqual([]);
  }, 60000);
});
