import { describe, expect, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// The build warns about a static trigger it does not know. A bound :trigger resolves at runtime, where nothing checked
// it: normalizeEnhancementTrigger returned the fallback for any unrecognised string and said nothing, so an island whose
// computed trigger was a typo mounted at page load with no signal at all. The runtime now warns once per value per page.

describe("a trigger the client runtime does not know", () => {
  it("warns once per value, naming it and listing the accepted triggers", async () => {
    const results = await runClientEngineProbe(`
      const seen = [];
      const originalWarn = console.warn;
      console.warn = (message) => { seen.push(String(message)); };
      let resolved = [];
      try {
        resolved.push(normalizeEnhancementTrigger("pointerdown", "immediate"));
        resolved.push(normalizeEnhancementTrigger("pointerdown", "immediate"));
        resolved.push(normalizeEnhancementTrigger("pointerdown", "immediate"));
      } finally {
        console.warn = originalWarn;
      }
      t("warned once", seen.length === 1, seen.length);
      t("names the value", seen.length === 1 && seen[0].includes('"pointerdown"'), seen[0]);
      t("names the fallback", seen.length === 1 && seen[0].includes('"immediate"'), seen[0]);
      t("lists the accepted triggers", seen.length === 1 && seen[0].includes("immediate, visible, interaction, idle, page-load, manual"), seen[0]);
      t("still falls back", resolved.every((value) => value === "immediate"), resolved.join(","));
    `);
    expectAllPass(results);
  });

  it("stays quiet for a known value and for no value at all", async () => {
    const results = await runClientEngineProbe(`
      const seen = [];
      const originalWarn = console.warn;
      console.warn = (message) => { seen.push(String(message)); };
      let valid = "";
      let absent = "";
      try {
        valid = normalizeEnhancementTrigger("interaction", "immediate");
        absent = normalizeEnhancementTrigger(null, "immediate");
        normalizeEnhancementTrigger(undefined, "immediate");
        normalizeEnhancementTrigger("", "immediate");
        normalizeEnhancementTrigger("   ", "immediate");
      } finally {
        console.warn = originalWarn;
      }
      t("no warnings", seen.length === 0, seen.join(" | "));
      t("known value resolves", valid === "interaction", valid);
      t("absent value falls back quietly", absent === "immediate", absent);
    `);
    expectAllPass(results);
  });

  it("warns for a second, different typo on the same page", async () => {
    const results = await runClientEngineProbe(`
      const seen = [];
      const originalWarn = console.warn;
      console.warn = (message) => { seen.push(String(message)); };
      try {
        normalizeEnhancementTrigger("pointerdown", "immediate");
        normalizeEnhancementTrigger("click", "immediate");
      } finally {
        console.warn = originalWarn;
      }
      t("two values, two warnings", seen.length === 2, seen.length);
    `);
    expectAllPass(results);
  });
});
