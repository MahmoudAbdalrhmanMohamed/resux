import { describe, expect, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A boolean attribute's name is its state, so the strings that spell that state mean it too. The server treats
// "false", "False" and " false " alike (isFalseBooleanAttributeValue in src/runtime/index.ts). A patch that applies a
// different rule in the browser leaves the attribute on an element the server rendered without it.

describe("client attribute patches and boolean string forms", () => {
  it("removes a boolean attribute for every string the server reads as false", async () => {
    const results = await runClientEngineProbe(`
      for (const value of [false, "false", "False", " false ", "FALSE"]) {
        const host = document.createElement("div");
        host.innerHTML = '<input data-rx-attr-b1="s0:b1" hidden>';
        document.body.appendChild(host);
        applyPatches("s0", [{ type: "attr", id: "b1", attr: "hidden", value: value }]);
        const element = document.querySelector('[data-rx-attr-b1="s0:b1"]');
        t("hidden removed for " + JSON.stringify(value), !element.hasAttribute("hidden"), "hidden=" + element.getAttribute("hidden"));
        host.remove();
      }
      const host = document.createElement("div");
      host.innerHTML = '<div data-rx-attr-b2="s0:b2" aria-hidden="true"></div>';
      document.body.appendChild(host);
      applyPatches("s0", [{ type: "attr", id: "b2", attr: "aria-hidden", value: false }]);
      const element = document.querySelector('[data-rx-attr-b2="s0:b2"]');
      t("aria-hidden keeps the value false", element.getAttribute("aria-hidden") === "false", "aria-hidden=" + element.getAttribute("aria-hidden"));
      host.remove();
    `);
    expectAllPass(results);
    expect(results.length).toBe(6);
  });
});
