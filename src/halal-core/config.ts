import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

export interface ReviewContact {
  name: string;
  email: string;
}

export interface ReviewEvidence {
  type: string;
  path: string;
  description: string;
}

export interface StricterRules {
  blockAiChatWithoutModeration?: boolean;
  blockUnmoderatedUserUploads?: boolean;
  [key: string]: boolean | undefined;
}

export interface HalalAIConfig {
  enabled?: boolean;
  strict?: boolean;
  blockProductionBuild?: boolean;
  requireAuthenticated?: boolean;
  scanRoutes?: boolean;
  scanMeta?: boolean;
  scanContent?: boolean;
  scanExternalLinks?: boolean;
  scanRuntimeConfig?: boolean;
  scanDynamicCode?: boolean;
  scanSegmentedStems?: boolean;
  scanDependencies?: boolean;
  /** Final pass over the built `.output` (catches bundled dependency code). On by default; hits are review-required, never an automatic block. */
  scanBuiltOutput?: boolean;
  /** Scan rendered pages and server-handler results at request time. On by default. */
  runtimeScan?: boolean;
  /** Responses longer than this are refused instead of passing uninspected. Default 256000. */
  runtimeScanMaxCharacters?: number;
  categories?: Record<string, "block" | "warn" | "review" | "allow">;
  /** Optional model second opinion on ambiguous warnings. Off by default. It can only escalate a warning to review_required. */
  secondOpinion?: { enabled?: boolean; model?: string; timeoutMs?: number; minConfidence?: number };
}

export interface ResuxHalalPolicy {
  projectName?: string;
  projectType?: string;
  description?: string;
  reviewContact?: ReviewContact;
  stricterRules?: StricterRules;
  additionalBlockedCategories?: string[];
  evidence?: ReviewEvidence[];
  internalTeamNotes?: string;
  halalAI?: HalalAIConfig;
}

const FORBIDDEN_FIELDS = [
  "enabled",
  "mode",
  "ignoreCoreRules",
  "allowBlockedCategories",
  "disableHarmDetection",
  "removeDefaultRules",
  "halalGuard",
];

export function validatePolicyConfig(config: Record<string, any>): ResuxHalalPolicy {
  if (!config) {
    return {};
  }

  for (const field of FORBIDDEN_FIELDS) {
    if (field in config) {
      throw new Error(
        `[resux-halal-core] Invalid configuration field "${field}". You are not permitted to disable, bypass, or weaken the core safety and halal guidelines of ResuxJS.`
      );
    }
  }

  if (config.halalAI) {
    if (config.halalAI.enabled === false) {
      throw new Error(
        `[resux-halal-core] Invalid configuration: "halalAI.enabled" cannot be set to false. You are not permitted to disable, bypass, or weaken the core safety and halal guidelines of ResuxJS.`
      );
    }
  }

  // Basic validation of types
  if (config.projectName && typeof config.projectName !== "string") {
    throw new Error("[resux-halal-core] 'projectName' must be a string.");
  }
  if (config.projectType && typeof config.projectType !== "string") {
    throw new Error("[resux-halal-core] 'projectType' must be a string.");
  }
  if (config.description && typeof config.description !== "string") {
    throw new Error("[resux-halal-core] 'description' must be a string.");
  }

  return config as ResuxHalalPolicy;
}

function stripUnquotedComment(value: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && value[i - 1] !== "\\") {
      inDouble = !inDouble;
    } else if (ch === "#" && !inSingle && !inDouble) {
      return value.slice(0, i).trim();
    }
  }
  return value.trim();
}

function stripWrappingQuotes(value: string): string {
  const clean = stripUnquotedComment(value);
  const isDoubleQuoted = clean.startsWith('"') && clean.endsWith('"');
  const isSingleQuoted = clean.startsWith("'") && clean.endsWith("'");
  const unquoted = isDoubleQuoted || isSingleQuoted ? clean.slice(1, -1) : clean;
  return isSingleQuoted ? unquoted : unquoted.replaceAll(String.raw`\$`, "$");
}

function applyDotEnvLine(line: string): void {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) {
    return;
  }
  const equalIndex = trimmed.indexOf("=");
  if (equalIndex === -1) {
    return;
  }
  const rawKey = trimmed.slice(0, equalIndex).trim();
  const key = rawKey.startsWith("export ") ? rawKey.slice(7).trim() : rawKey;
  if (!key || key.startsWith("VITE_") || process.env[key] !== undefined) {
    return;
  }
  const rawValue = trimmed.slice(equalIndex + 1).trim();
  process.env[key] = stripWrappingQuotes(rawValue);
}

export function loadProjectDotEnv(appRoot: string): void {
  const envFiles = [".env.local", ".env"];
  for (const file of envFiles) {
    const fullPath = path.join(appRoot, file);
    if (!existsSync(fullPath)) {
      continue;
    }
    try {
      const content = readFileSync(fullPath, "utf8");
      for (const line of content.split(/\r?\n/)) {
        applyDotEnvLine(line);
      }
    } catch {
      // Ignore unreadable .env files
    }
  }
}

export async function loadMainResuxConfig(appRoot: string): Promise<Record<string, any>> {
  const possiblePaths = [
    path.join(appRoot, "resux.config.ts"),
    path.join(appRoot, "resux.config.js"),
    path.join(appRoot, "resux.config.mjs"),
  ];

  for (const configPath of possiblePaths) {
    if (existsSync(configPath)) {
      try {
        let compiledSource: string;
        if (configPath.endsWith(".ts")) {
          const source = readFileSync(configPath, "utf8");
          const normalized = source.replace(/\bdefineResuxConfig\s*\(/g, "(");
          compiledSource = ts.transpileModule(normalized, {
            compilerOptions: {
              target: ts.ScriptTarget.ES2022,
              module: ts.ModuleKind.ES2022
            }
          }).outputText;
        } else {
          compiledSource = readFileSync(configPath, "utf8");
        }

        const tempPath = path.join(appRoot, `.resux-temp-config-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
        writeFileSync(tempPath, compiledSource, "utf8");

        try {
          const fileUrl = pathToFileURL(tempPath).href;
          const module = await import(fileUrl);
          const config = module.default || module;
          return config;
        } finally {
          try {
            unlinkSync(tempPath);
          } catch {
            // Ignore cleanup errors for temporary config file
          }
        }
      } catch (err: any) {
        console.warn(`[resux-halal-core] Warning: failed to load resux.config.ts for Halal AI check: ${err.message}`);
      }
    }
  }
  return {};
}

export async function loadProjectPolicy(appRoot: string): Promise<ResuxHalalPolicy> {
  loadProjectDotEnv(appRoot);
  const policy: ResuxHalalPolicy = {};

  try {
    const mainConfig = await loadMainResuxConfig(appRoot);
    if (mainConfig.halalAI) {
      policy.halalAI = mainConfig.halalAI;
    }
    if (mainConfig.projectType) {
      policy.projectType = mainConfig.projectType;
    }
  } catch (err: any) {
    if (err.message.includes("not permitted to disable")) {
      throw err;
    }
  }

  const possiblePaths = [
    path.join(appRoot, "resux.halal.config.ts"),
    path.join(appRoot, "resux.halal.config.js"),
    path.join(appRoot, "resux.halal.config.mjs"),
  ];

  for (const configPath of possiblePaths) {
    if (existsSync(configPath)) {
      try {
        const fileUrl = pathToFileURL(configPath).href;
        const module = await import(fileUrl);
        const config = module.default || module;
        const validated = validatePolicyConfig(config);
        Object.assign(policy, validated);
        break;
      } catch (err: any) {
        throw new Error(`[resux-halal-core] Failed to load halal configuration at ${configPath}: ${err.message}`);
      }
    }
  }

  return validatePolicyConfig(policy);
}
