import { describe, expect, it } from "vitest";
import { defaultFeaturesForTemplate, resolveStarterFeatureSelection } from "../src/create-features.js";

// The creator merges two things that look alike and are not: the features a template ships with, and the features the
// user asked for. `--features` adds to the template's own list, which is what the CLI reference documents. The
// interactive prompts are different: they ask about every feature, so their answers are the selection. Adding the
// template's defaults back into those answers turned a "no" into a "yes" and the scaffold then contained a feature the
// user had just declined.

describe("starter feature selection", () => {
  it("adds an explicit --features list to the features the template ships", () => {
    const selection = resolveStarterFeatureSelection(defaultFeaturesForTemplate("default"), {
      source: "flags",
      features: ["i18n", "pwa"],
    });

    expect(selection.features).toEqual(["seo", "i18n", "pwa"]);
    expect(selection.templateDefaults).toEqual(["seo"]);
    expect(selection.added).toEqual(["i18n", "pwa"]);
    expect(selection.source).toBe("flags");
  });

  it("reports nothing as added when the flag only repeats a template default", () => {
    const selection = resolveStarterFeatureSelection(defaultFeaturesForTemplate("default"), {
      source: "flags",
      features: ["seo"],
    });

    expect(selection.features).toEqual(["seo"]);
    expect(selection.added).toEqual([]);
  });

  it("lets the interactive answers decide, including removing a feature the template ships", () => {
    const selection = resolveStarterFeatureSelection(defaultFeaturesForTemplate("default"), {
      source: "prompts",
      features: ["i18n"],
    });

    expect(selection.features).toEqual(["i18n"]);
    expect(selection.features).not.toContain("seo");
    expect(selection.source).toBe("prompts");
  });

  it("uses the template's own features when nobody was asked and nothing was passed", () => {
    expect(resolveStarterFeatureSelection(defaultFeaturesForTemplate("dashboard"), null)).toEqual({
      features: ["seo", "tailwind", "server-api"],
      templateDefaults: ["seo", "tailwind", "server-api"],
      added: [],
      source: "template",
    });
  });

  it("keeps a template with no optional features empty", () => {
    expect(resolveStarterFeatureSelection(defaultFeaturesForTemplate("minimal"), null).features).toEqual([]);
  });
});
