import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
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
  /** Responses longer than this are refused instead of passing uninspected. Default 500000. */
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

const RELATIVE_SPECIFIER = /((?:from|import)\s*\(?\s*)(["'])(\.{1,2}\/[^"']*)\2/g;

/**
 * Rewrites relative import and export specifiers to absolute file URLs. The config is imported from a temp file
 * outside the project so a read-only app root cannot fail the load, and a relative specifier would otherwise be
 * resolved against that temp directory instead of the project.
 */
function absolutiseRelativeSpecifiers(source: string, configDir: string): string {
  return source.replace(RELATIVE_SPECIFIER, (_match: string, prefix: string, quote: string, specifier: string) => {
    return `${prefix}${quote}${pathToFileURL(path.resolve(configDir, specifier)).href}${quote}`;
  });
}

/**
 * Points `import.meta.url`, `.dirname` and `.filename` at the config's real file. The module is imported from a temp
 * directory, so without this a config that derives a path from its own location (a policy file next to it, a content
 * directory, a secret) would read or write the temp directory instead. That fails quietly rather than loudly, which
 * is why it is pinned here instead of documented.
 */
function pinSelfReference(source: string, configPath: string): string {
  const fileUrl = JSON.stringify(pathToFileURL(configPath).href);
  const dirname = JSON.stringify(path.dirname(configPath));
  return source
    .replace(/import\.meta\.filename\b/g, JSON.stringify(configPath))
    .replace(/import\.meta\.dirname\b/g, dirname)
    .replace(/import\.meta\.url\b/g, fileUrl);
}

/**
 * Imports the transpiled config from a directory in the OS temp area. This is the read-only fallback only.
 *
 * A module resolves its imports from where it sits, so this path cannot preserve everything the project's own
 * directory does: relative specifiers are made absolute, the project's node_modules is linked in, and import.meta is
 * pointed at the config's real file. A package hoisted above the app root, a `#imports` map in the app's
 * package.json and a computed `import.meta.resolve` specifier are approximations here, which is why it runs only
 * when the project's own directory cannot be written at all.
 */
async function importFromTempDir(compiledSource: string, configPath: string, appRoot: string): Promise<Record<string, any>> {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "resux-config-"));
  try {
    const nodeModules = path.join(appRoot, "node_modules");
    if (existsSync(nodeModules)) {
      try {
        symlinkSync(nodeModules, path.join(tempDir, "node_modules"), "junction");
      } catch {
        // Without the link a bare import in the config cannot resolve; that surfaces as a load failure, never as a
        // default policy.
      }
    }
    const tempPath = path.join(tempDir, "resux.config.mjs");
    writeFileSync(
      tempPath,
      pinSelfReference(absolutiseRelativeSpecifiers(compiledSource, path.dirname(configPath)), configPath),
      "utf8",
    );
    const module = await import(pathToFileURL(tempPath).href);
    return module.default || module;
  } finally {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors for the temporary config directory.
    }
  }
}

/**
 * Imports the transpiled config.
 *
 * The temp module is written next to the config file first, which is where it has always been written: every import
 * form the project itself supports resolves exactly as it does for the project, including a package hoisted above
 * the app root, a `#imports` map in the app's package.json and a computed `import.meta.resolve` specifier. Only when
 * that write fails, which is what a read-only app root does, does it fall back to a directory in the OS temp area.
 */
async function importTranspiledConfig(compiledSource: string, configPath: string, appRoot: string): Promise<Record<string, any>> {
  const tempPath = path.join(
    path.dirname(configPath),
    `.resux-temp-config-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`,
  );
  try {
    writeFileSync(tempPath, compiledSource, "utf8");
  } catch {
    // The project's own directory is not writable (a container image, a sandboxed build, a mounted source tree).
    return await importFromTempDir(compiledSource, configPath, appRoot);
  }
  try {
    const module = await import(pathToFileURL(tempPath).href);
    return module.default || module;
  } finally {
    try {
      unlinkSync(tempPath);
    } catch {
      // Ignore cleanup errors for the temporary config file.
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
    if (!existsSync(configPath)) {
      continue;
    }
    try {
      const source = readFileSync(configPath, "utf8");
      const compiledSource = configPath.endsWith(".ts")
        ? ts.transpileModule(source.replace(/\bdefineResuxConfig\s*\(/g, "("), {
            compilerOptions: {
              target: ts.ScriptTarget.ES2022,
              module: ts.ModuleKind.ES2022,
            },
          }).outputText
        : source;
      return await importTranspiledConfig(compiledSource, configPath, appRoot);
    } catch (err: any) {
      // A config that exists and cannot be loaded is not a project without a config. Its policy is unknown, and
      // running the scanner on the defaults would silently drop every category the project hardened, so this throws
      // and the caller refuses instead.
      throw new Error(`[resux-halal-core] Failed to load resux configuration at ${configPath}: ${err?.message ?? err}`);
    }
  }
  return {};
}

export async function loadProjectPolicy(appRoot: string): Promise<ResuxHalalPolicy> {
  loadProjectDotEnv(appRoot);
  const policy: ResuxHalalPolicy = {};

  // A config that exists and cannot be loaded throws here, and the caller must refuse: the dedicated
  // resux.halal.config.ts path below has always rethrown, and the main config now follows the same rule.
  const mainConfig = await loadMainResuxConfig(appRoot);
  if (mainConfig.halalAI) {
    policy.halalAI = mainConfig.halalAI;
  }
  if (mainConfig.projectType) {
    policy.projectType = mainConfig.projectType;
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
