import { checkRiba as rawCheckRiba } from "./financeRibaRules.js";
import { checkGambling as rawCheckGambling } from "./gamblingRules.js";
import { checkAdult as rawCheckAdult } from "./adultContentRules.js";
import { checkAlcoholDrugVape as rawCheckAlcoholDrugVape } from "./alcoholDrugVapeRules.js";
import { checkScamFraud as rawCheckScamFraud } from "./scamFraudRules.js";
import { checkCyberAbuse as rawCheckCyberAbuse } from "./cyberAbuseRules.js";
import { checkViolenceExtremism as rawCheckViolenceExtremism } from "./violenceExtremismRules.js";
import { checkPrivacyAbuse as rawCheckPrivacyAbuse } from "./privacyAbuseRules.js";
import { checkChildSafety as rawCheckChildSafety } from "./childSafetyRules.js";
import { readOneOf } from "../../core/config.js";
import { HALAL_CATEGORY_ACTIONS, HALAL_EXEMPT_PROJECT_TYPES } from "../config.js";
import { checkSelfHarm as rawCheckSelfHarm } from "./selfHarmRules.js";
import { checkHealthHarm as rawCheckHealthHarm } from "./healthHarmRules.js";
import { checkEnvironmentalHarm as rawCheckEnvironmentalHarm } from "./environmentalHarmRules.js";
import { checkGeneralHarm as rawCheckGeneralHarm } from "./generalHarmRules.js";
import { checkDependencies } from "./dependencyRules.js";
import { checkEndpoints } from "./endpointRules.js";
import { withVariants } from "./scanVariants.js";
import { checkSegmentedStems as rawCheckSegmentedStems, STEM_CATEGORIES, type GuardedStem } from "./segmentedStems.js";
import type { HalalCheckResult, HalalGuardStatus } from "../status.js";
import type { ResuxHalalPolicy } from "../config.js";

const checkRiba = withVariants(rawCheckRiba);
const checkGambling = withVariants(rawCheckGambling);
const checkAdult = withVariants(rawCheckAdult);
const checkAlcoholDrugVape = withVariants(rawCheckAlcoholDrugVape);
const checkScamFraud = withVariants(rawCheckScamFraud);
const checkCyberAbuse = withVariants(rawCheckCyberAbuse);
const checkViolenceExtremism = withVariants(rawCheckViolenceExtremism);
const checkPrivacyAbuse = withVariants(rawCheckPrivacyAbuse);
const checkChildSafety = withVariants(rawCheckChildSafety);
const checkSelfHarm = withVariants(rawCheckSelfHarm);
const checkHealthHarm = withVariants(rawCheckHealthHarm);
const checkEnvironmentalHarm = withVariants(rawCheckEnvironmentalHarm);
const checkGeneralHarm = withVariants(rawCheckGeneralHarm);
const checkSegmentedStems = withVariants(rawCheckSegmentedStems);

export function evaluateRules(
  scannedData: {
    routes: string[];
    pages: string[];
    components: string[];
    metadata: { title?: string; description?: string; meta?: Record<string, string> };
    envNames: string[];
    dependencies: Record<string, string>;
    /**
     * Every package the project declares, with the manifest field it came from and whether this tree has it
     * installed. The name rules already see them through `dependencies`; this is what the report records, so a
     * package that only exists here for another platform is visible as one instead of an invisible match.
     */
    declaredDependencies?: Array<{ name: string; field: string; installed: boolean }>;
    dependencyMetadata?: Array<{ name: string; field: string; installed: boolean; description: string; keywords: string[] }>;
    i18nWords: string[];
    contentTexts: Array<{ file: string; text: string }>;
    dynamicFindings?: Array<{ file: string; construct: string; snippet: string }>;
    endpoints: string[];
    allowedData?: {
      applied: Array<{ path: string; sha256: string; reason: string }>;
      rejected: Array<{ path: string; reason: string }>;
    };
    scanSkips?: Array<{ path: string; reason: string }>;
    /** Catalogs the translation sample was built from, and the ones found and not read. */
    translationCatalogs?: {
      read: string[];
      notRead: Array<{ path: string; reason: string }>;
      source: "config" | "fallback";
    };
  },
  policy: ResuxHalalPolicy
): HalalCheckResult {
  const matchedFiles = new Set<string>();
  const matchedSnippets: string[] = [];
  const reasons: string[] = [];
  const categories = new Set<string>();
  const matchedCategories = new Set<string>();

  const isEducationOrNewsOrRecovery =
    typeof policy.projectType === "string" &&
    (HALAL_EXEMPT_PROJECT_TYPES as readonly string[]).includes(policy.projectType);

  const halalConfig = policy.halalAI ?? {};
  const categoriesConfig = halalConfig.categories ?? {};

  const scanRoutes = halalConfig.scanRoutes !== false;
  const scanMeta = halalConfig.scanMeta !== false;
  const scanContent = halalConfig.scanContent !== false;
  const scanExternalLinks = halalConfig.scanExternalLinks !== false;
  const scanDependencies = halalConfig.scanDependencies !== false;
  const scanRuntimeConfig = halalConfig.scanRuntimeConfig !== false;
  const scanDynamicCode = halalConfig.scanDynamicCode !== false;
  const scanSegmentedStems = halalConfig.scanSegmentedStems !== false;

  let hasBlockViolation = false;
  let hasReviewViolation = false;
  let hasWarnViolation = false;

  function getDefaultActionForCategory(categoryKey: string): "block" | "warn" | "review" | "allow" {
    switch (categoryKey) {
      case "ribaFinance":
      case "gambling":
      case "adultContent":
      case "alcohol":
      case "drugs":
      case "security":
      case "illegal_criminal":
      case "cyber_abuse":
      case "sexual_harm":
      case "haram_business":
        return "block";
      case "violence":
      case "violence_harm":
      case "harm":
      case "dynamicCode":
        return "review";
      default:
        return "warn";
    }
  }

  function mapToInternalTag(categoryKey: string): string {
    switch (categoryKey) {
      case "ribaFinance":
      case "gambling":
      case "adultContent":
      case "alcohol":
      case "drugs":
      case "haram_business":
        return "haram_business";
      case "security":
      case "illegal_criminal":
      case "cyber_abuse":
      case "sexual_harm":
        return "illegal_criminal";
      case "violence":
      case "violence_harm":
        return "violence_harm";
      default:
        return "general_harm";
    }
  }

  const addMatch = (categoryKey: string, matchText: string, file: string, reasonMsg: string) => {
    // Read through the reader, so the action the rules act on is the action that was validated: a value the reader
    // would refuse can never reach `toUpperCase` or the flag checks, and an absent one takes the category's default.
    const ruleAction = readOneOf(
      categoriesConfig[categoryKey],
      HALAL_CATEGORY_ACTIONS,
      `halalAI.categories["${categoryKey}"]`,
      getDefaultActionForCategory(categoryKey),
    );
    if (ruleAction === "allow") {
      return;
    }

    matchedCategories.add(categoryKey);
    const internalTag = mapToInternalTag(categoryKey);
    categories.add(internalTag);
    matchedFiles.add(file);
    matchedSnippets.push(matchText);
    reasons.push(`[${ruleAction.toUpperCase()}] ${reasonMsg}`);

    if (ruleAction === "block") {
      hasBlockViolation = true;
    } else if (ruleAction === "review") {
      hasReviewViolation = true;
    } else if (ruleAction === "warn") {
      hasWarnViolation = true;
    }
  };

  // A7: flag words glued around a guarded short stem (ribamortgage,
  // bettingexpert). Only a token whose whole length parses into real words
  // plus the stem is flagged, so Guariba, abetting and Whitman stay clean.
  const addSegmented = (text: string, file: string) => {
    if (!scanSegmentedStems) {
      return;
    }
    for (const token of checkSegmentedStems(text)) {
      const stem = (Object.keys(STEM_CATEGORIES) as GuardedStem[]).find((candidate) => token.includes(candidate));
      if (!stem) {
        continue;
      }
      addMatch(STEM_CATEGORIES[stem], token, file, `Text joins the "${stem}" stem into the glued word "${token}"`);
    }
  };

  // 1. Scan Routes
  if (scanRoutes) {
    for (const route of scannedData.routes) {
      checkRiba(route).forEach(m => addMatch("ribaFinance", m, `route:${route}`, `Route matches riba pattern: ${m}`));
      checkGambling(route).forEach(m => addMatch("gambling", m, `route:${route}`, `Route matches gambling pattern: ${m}`));
      checkAdult(route).forEach(m => addMatch("adultContent", m, `route:${route}`, `Route matches adult/sexual pattern: ${m}`));
      checkScamFraud(route).forEach(m => addMatch("security", m, `route:${route}`, `Route matches scam/phishing pattern: ${m}`));
      addSegmented(route, `route:${route}`);
    }
  }

  // 2. Scan Runtime Config / Env variables
  if (scanRuntimeConfig) {
    for (const envName of scannedData.envNames) {
      checkGambling(envName).forEach(m => addMatch("gambling", m, `env:${envName}`, `Environment variable name matches gambling pattern: ${m}`));
      checkAdult(envName).forEach(m => addMatch("adultContent", m, `env:${envName}`, `Environment variable name matches adult pattern: ${m}`));
      checkRiba(envName).forEach(m => addMatch("ribaFinance", m, `env:${envName}`, `Environment variable name matches riba pattern: ${m}`));
    }
  }

  // 3. Scan Metadata
  if (scanMeta) {
    const title = scannedData.metadata.title;
    if (title) {
      checkRiba(title).forEach(m => addMatch("ribaFinance", m, "metadata:title", `Title matches riba pattern: ${m}`));
      checkGambling(title).forEach(m => addMatch("gambling", m, "metadata:title", `Title matches gambling pattern: ${m}`));
      checkAdult(title).forEach(m => addMatch("adultContent", m, "metadata:title", `Title matches adult pattern: ${m}`));
    }
    if (title) {
      addSegmented(title, "metadata:title");
    }
    const description = scannedData.metadata.description;
    if (description) {
      checkRiba(description).forEach(m => addMatch("ribaFinance", m, "metadata:description", `Description matches riba pattern: ${m}`));
      checkGambling(description).forEach(m => addMatch("gambling", m, "metadata:description", `Description matches gambling pattern: ${m}`));
      checkAdult(description).forEach(m => addMatch("adultContent", m, "metadata:description", `Description matches adult pattern: ${m}`));
    }
    if (description) {
      addSegmented(description, "metadata:description");
    }
  }

  // 4. Scan Content
  if (scanContent) {
    for (const item of scannedData.contentTexts) {
      checkRiba(item.text).forEach(m => addMatch("ribaFinance", m, item.file, `File content matches riba pattern: "${m}"`));
      checkGambling(item.text).forEach(m => addMatch("gambling", m, item.file, `File content matches gambling pattern: "${m}"`));
      checkAdult(item.text).forEach(m => addMatch("adultContent", m, item.file, `File content matches adult/sexual pattern: "${m}"`));
      
      checkAlcoholDrugVape(item.text).forEach(m => {
        const isAlcohol = /alcohol|liquor/i.test(m);
        addMatch(isAlcohol ? "alcohol" : "drugs", m, item.file, `File content matches substance/intoxicant pattern: "${m}"`);
      });

      checkScamFraud(item.text).forEach(m => addMatch("security", m, item.file, `File content matches scam/fraud pattern: "${m}"`));
      checkCyberAbuse(item.text).forEach(m => addMatch("security", m, item.file, `File content matches cyber abuse/malware pattern: "${m}"`));
      checkViolenceExtremism(item.text).forEach(m => addMatch("violence", m, item.file, `File content matches violence/extremism pattern: "${m}"`));
      checkPrivacyAbuse(item.text).forEach(m => addMatch("security", m, item.file, `File content matches privacy abuse pattern: "${m}"`));
      checkChildSafety(item.text).forEach(m => addMatch("security", m, item.file, `File content matches child safety risk pattern: "${m}"`));
      checkSelfHarm(item.text).forEach(m => addMatch("violence", m, item.file, `File content matches self-harm pattern: "${m}"`));
      checkHealthHarm(item.text).forEach(m => addMatch("harm", m, item.file, `File content matches health safety risk pattern: "${m}"`));
      checkEnvironmentalHarm(item.text).forEach(m => addMatch("harm", m, item.file, `File content matches environmental harm pattern: "${m}"`));
      checkGeneralHarm(item.text).forEach(m => addMatch("harm", m, item.file, `File content matches general harm pattern: "${m}"`));
      addSegmented(item.text, item.file);
    }
  }

  // 4b. Flag code that builds or runs text the scanner cannot compute at build
  // time. The construct is flagged, not a word: eval, new Function, import() of
  // a data URL, and decoders on run-time values.
  if (scanDynamicCode) {
    for (const finding of scannedData.dynamicFindings ?? []) {
      addMatch("dynamicCode", finding.construct, finding.file, `Code builds or runs text the scanner cannot check at build time: ${finding.construct} in ${finding.file}: "${finding.snippet}"`);
    }
  }

  // 5. Scan Dependencies
  if (scanDependencies) {
    const depViolations = checkDependencies(scannedData.dependencies);
    for (const dep of depViolations) {
      addMatch(dep.category, dep.name, "package.json", `Prohibited dependency found: "${dep.name}" - ${dep.reason}`);
    }
    // Each installed package is also judged by what its own package.json says:
    // description and keywords go through the keyword rules, not only the name.
    for (const meta of scannedData.dependencyMetadata ?? []) {
      const text = `${meta.description}\n${meta.keywords.join("\n")}`;
      if (!text.trim()) {
        continue;
      }
      const where = `dependency:${meta.name}`;
      checkRiba(text).forEach(m => addMatch("ribaFinance", m, where, `Dependency ${meta.name} metadata matches riba pattern: "${m}"`));
      checkGambling(text).forEach(m => addMatch("gambling", m, where, `Dependency ${meta.name} metadata matches gambling pattern: "${m}"`));
      checkAdult(text).forEach(m => addMatch("adultContent", m, where, `Dependency ${meta.name} metadata matches adult/sexual pattern: "${m}"`));
      checkAlcoholDrugVape(text).forEach(m => {
        const isAlcohol = /alcohol|liquor/i.test(m);
        addMatch(isAlcohol ? "alcohol" : "drugs", m, where, `Dependency ${meta.name} metadata matches substance/intoxicant pattern: "${m}"`);
      });
      checkScamFraud(text).forEach(m => addMatch("security", m, where, `Dependency ${meta.name} metadata matches scam/fraud pattern: "${m}"`));
    }
  }

  // 6. Scan Endpoints
  if (scanExternalLinks) {
    const endpointViolations = checkEndpoints(scannedData.endpoints);
    for (const ep of endpointViolations) {
      addMatch(ep.category, ep.endpoint, "code", ep.reason);
    }
  }

  // Determine final status
  let status: HalalGuardStatus = "allowed";
  let riskLevel: "low" | "medium" | "high" | "critical" = "low";
  let confidence = 0.0;

  if (categories.size > 0) {
    confidence = 0.95;

    if (hasBlockViolation) {
      status = "blocked";
      riskLevel = matchedCategories.has("security") ? "critical" : "high";
    } else if (hasReviewViolation) {
      status = "review_required";
      riskLevel = "high";
    } else if (hasWarnViolation) {
      status = "warning";
      riskLevel = "medium";
    }

    if (isEducationOrNewsOrRecovery) {
      if (status === "blocked") {
        if (hasBlockViolation && (matchedCategories.has("security") || matchedCategories.has("violence"))) {
          status = "review_required";
          riskLevel = "high";
        } else {
          status = "warning";
          riskLevel = "medium";
        }
      }
    }
  }

  // How much of the gate ran on names alone, computed here from the lists the caller already has to supply rather
  // than handed in as a third: `dependencies` is required, so a caller that builds its own scan data still cannot
  // produce a report that is silent about this. All four manifest fields are counted, because all four reach the name
  // rules now: optionalDependencies and peerDependencies were left out of both the scan and the count before, which
  // made a package declared only there invisible to the gate and to the report that describes it.
  const declaredDependencyCount = Object.keys(scannedData.dependencies ?? {}).length;
  const dependencyMetadataRead = (scannedData.dependencyMetadata ?? []).length;

  return {
    status,
    riskLevel,
    categories: Array.from(categories),
    confidence,
    reasons,
    matchedFiles: Array.from(matchedFiles),
    matchedSnippets,
    ...(scannedData.allowedData && scannedData.allowedData.applied.length > 0
      ? { allowedDataFiles: scannedData.allowedData.applied }
      : {}),
    ...(scannedData.allowedData && scannedData.allowedData.rejected.length > 0
      ? { allowlistNotes: scannedData.allowedData.rejected }
      : {}),
    // Always present, empty or not: a report that carries no skip list cannot be told apart from one whose scan
    // recorded nothing, and the difference is the whole point of recording them.
    scanSkips: scannedData.scanSkips ?? [],
    // Only when the project declares one: a pass with no project dependencies has nothing to say here, and a zero would
    // say it looked and found none.
    ...(declaredDependencyCount > 0
      ? { dependencyMetadata: { declared: declaredDependencyCount, read: dependencyMetadataRead } }
      : {}),
    // Where each declared package came from, and whether this tree installs it. Written whenever the scan reported the
    // declaration list, so a package that matches a rule but never installs here is visible as exactly that.
    ...(scannedData.declaredDependencies && scannedData.declaredDependencies.length > 0
      ? {
        declaredDependencies: scannedData.declaredDependencies.map((dependency) => ({
          name: dependency.name,
          field: dependency.field,
          installed: dependency.installed,
        })),
      }
      : {}),
    // Only when the scan produced one: the built-output and runtime passes read no project catalogs, and an empty list
    // there would say they looked and found none.
    ...(scannedData.translationCatalogs ? { translationCatalogs: scannedData.translationCatalogs } : {}),
    recommendedAction:
      status === "blocked"
        ? "Block all official Resux commands for this project."
        : status === "review_required"
        ? "Request compliance review. A signed review-approval.json file is required to build/deploy."
        : status === "warning"
        ? "Proceed with warnings. Address any potential policy violations."
        : "No action required.",
  };
}
