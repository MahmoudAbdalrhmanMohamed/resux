/**
 * The starter vocabulary the creator offers, and the one rule that decides which optional features a scaffold gets.
 *
 * It sits apart from the creator because that rule is the part that can be wrong without any file changing. A template
 * ships features of its own, `--features` adds to them, and the interactive prompts ask about every feature. Merging the
 * template's defaults back into the prompt answers turned a "no" into a "yes" and made the printed summary claim the
 * user had selected something they had not.
 */

export type StarterTemplate =
  | "minimal"
  | "default"
  | "full"
  | "i18n"
  | "pwa"
  | "media"
  | "package-compatibility"
  | "dashboard";

export type StarterFeature =
  | "seo"
  | "i18n"
  | "media"
  | "pwa"
  | "tailwind"
  | "package-compatibility"
  | "server-api"
  | "tests";

export const starterTemplates: StarterTemplate[] = [
  "minimal",
  "default",
  "full",
  "i18n",
  "pwa",
  "media",
  "package-compatibility",
  "dashboard",
];

export const starterFeatures: StarterFeature[] = [
  "seo",
  "i18n",
  "media",
  "pwa",
  "tailwind",
  "package-compatibility",
  "server-api",
  "tests",
];

export function uniqueFeatures(features: StarterFeature[]): StarterFeature[] {
  return [...new Set(features)];
}

/** The optional features a template includes without being asked. */
export function defaultFeaturesForTemplate(template: StarterTemplate): StarterFeature[] {
  if (template === "minimal") {
    return [];
  }
  if (template === "full") {
    return ["seo", "i18n", "media", "pwa", "tailwind", "package-compatibility", "server-api", "tests"];
  }
  if (template === "i18n") {
    return ["i18n"];
  }
  if (template === "pwa") {
    return ["pwa"];
  }
  if (template === "media") {
    return ["media"];
  }
  if (template === "package-compatibility") {
    return ["package-compatibility"];
  }
  if (template === "dashboard") {
    return ["seo", "tailwind", "server-api"];
  }
  return ["seo"];
}

/** The features the user asked for, and where the asking happened. */
export interface StarterFeatureAnswers {
  /** `flags` for an explicit `--features` list, `prompts` for the interactive answers. */
  source: "flags" | "prompts";
  features: StarterFeature[];
}

export interface StarterFeatureSelection {
  /** Every optional feature the scaffold writes. */
  features: StarterFeature[];
  /** The features the template includes on its own. */
  templateDefaults: StarterFeature[];
  /** The features `--features` added on top of the template's defaults. */
  added: StarterFeature[];
  /** Where the selection came from: the template alone, `--features`, or the prompts. */
  source: "template" | "flags" | "prompts";
}

/**
 * `--features` adds to what the template ships, which is what the CLI reference documents ("Add verified starter
 * features"): asking for i18n on the default template keeps the SEO the template is built around.
 *
 * The prompts are different. They ask about every feature, showing the template's own as their defaults, so an answer
 * is a decision: a "no" to a feature the template ships has to remove it. Adding the defaults back afterwards made that
 * answer unobservable, and the scaffold then contained a feature the user had just declined.
 */
export function resolveStarterFeatureSelection(
  templateDefaults: StarterFeature[],
  answers: StarterFeatureAnswers | null,
): StarterFeatureSelection {
  if (!answers) {
    return { features: templateDefaults, templateDefaults, added: [], source: "template" };
  }
  const added = answers.features.filter((feature) => !templateDefaults.includes(feature));
  if (answers.source === "prompts") {
    return { features: uniqueFeatures(answers.features), templateDefaults, added: [], source: "prompts" };
  }
  return {
    features: uniqueFeatures([...templateDefaults, ...answers.features]),
    templateDefaults,
    added,
    source: "flags",
  };
}
