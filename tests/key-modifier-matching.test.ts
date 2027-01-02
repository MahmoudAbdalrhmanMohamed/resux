import { describe, expect, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A key filter the runtime does not recognise used to be dropped, which left the filter list empty and returned true: a
// mistyped `.Enter` fired on every key rather than on none. The template compiler rejects an unknown modifier before it
// can reach the browser, so this pins the runtime's own rule for the paths that do not go through it - a hand-written
// data-rx-mod attribute, or markup built by one version and served by another.
describe("a key filter the runtime does not recognise", () => {
  it("matches nothing, while the correctly spelled one still matches its key", async () => {
    const results = await runClientEngineProbe(`
      t(".Enter does not match key a", keyMatches({ key: "a" }, ["Enter"]) === false, "");
      t(".Enter does not match Enter either, the way Vue reads it", keyMatches({ key: "Enter" }, ["Enter"]) === false, "");
      t(".enter still matches Enter", keyMatches({ key: "Enter" }, ["enter"]) === true, "");
      t(".enter does not match a", keyMatches({ key: "a" }, ["enter"]) === false, "");
      t("a mixed list still matches either", keyMatches({ key: "Tab" }, ["enter", "tab"]) === true, "");
      t("a plain keydown with no filters still runs on every key", keyMatches({ key: "a" }, []) === true, "");
      t("a control modifier is not a key filter", keyMatches({ key: "a" }, ["prevent", "ctrl"]) === true, "");
      t("an unknown filter beside a known one does not widen it", keyMatches({ key: "a" }, ["enter", "Entr"]) === false, "");
    `);
    expectAllPass(results);
  });
});

describe("every alias in the key table is a key filter", () => {
  it("matches its own key and nothing else, including the arrow names that are also mouse buttons", async () => {
    const results = await runClientEngineProbe(`
      const aliases = { enter: ["Enter"], tab: ["Tab"], delete: ["Delete", "Backspace"], esc: ["Escape"], escape: ["Escape"], space: [" "], up: ["ArrowUp"], down: ["ArrowDown"], left: ["ArrowLeft"], right: ["ArrowRight"] };
      for (const [modifier, keys] of Object.entries(aliases)) {
        for (const key of keys) {
          t("." + modifier + " matches " + JSON.stringify(key), keyMatches({ key }, [modifier]) === true, "");
        }
        t("." + modifier + " does not match a", keyMatches({ key: "a" }, [modifier]) === false, "");
      }
      t("@click.left still reads as the left button", mouseButtonMatches({ button: 0 }, ["left"]) === true, "");
      t("@click.left does not read as the right button", mouseButtonMatches({ button: 2 }, ["left"]) === false, "");
      t("@click.right reads as the right button", mouseButtonMatches({ button: 2 }, ["right"]) === true, "");
    `);
    expectAllPass(results);
  });
});
