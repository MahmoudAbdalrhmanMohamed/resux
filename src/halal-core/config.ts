import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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
  evidence?: ReviewEvidence[];
  halalAI?: HalalAIConfig;
}

// Removed from ResuxHalalPolicy because no rule read them: `stricterRules` (and the two switches it named),
// `additionalBlockedCategories` and `internalTeamNotes`. A project that sets one believes it tightened the scan, so the
// setting is rejected rather than silently doing nothing. The check stays here for policies written in JavaScript or
// JSON, where nothing type-checks the object: a config that still carries one of these names fails at load and is told
// to use `halalAI.categories`, which the scan does read.
const UNIMPLEMENTED_FIELDS = ["stricterRules", "additionalBlockedCategories", "internalTeamNotes"];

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

  for (const field of UNIMPLEMENTED_FIELDS) {
    if (config[field] !== undefined) {
      throw new Error(
        `[resux-halal-core] Unsupported configuration field "${field}". It is not part of the policy any more, and no rule ever read it, so setting it would not change the scan. Remove it, or use "halalAI.categories" to set a category action.`
      );
    }
  }

  if (config.halalAI) {
    if (config.halalAI.enabled === false) {
      throw new Error(
        `[resux-halal-core] Invalid configuration: "halalAI.enabled" cannot be set to false. You are not permitted to disable, bypass, or weaken the core safety and halal guidelines of ResuxJS.`
      );
    }
    // The runtime scan is the only layer that reads content which exists only while the server runs, and nothing else
    // inspects it on the way out. A switch that promised to turn it off was documented and never took effect in a
    // deployment; it is now refused instead of being either a bypass or a lie.
    if (config.halalAI.runtimeScan === false) {
      throw new Error(
        `[resux-halal-core] Invalid configuration: "halalAI.runtimeScan" cannot be set to false. The runtime scan is the only layer that reads content which exists only at request time - a database row, an API payload, a value echoed from a query string - and nothing else inspects that content on its way to the browser, so it cannot be turned off. A response that is too large to inspect is refused rather than passed; if a route legitimately serves large bodies, raise "halalAI.runtimeScanMaxCharacters" deliberately.`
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

/** The shipped copy of the main config that a build leaves in a deployment, relative to the Nitro output's server dir. */
export const SHIPPED_CONFIG_RELATIVE = path.join("chunks", "raw", "config.mjs");

/**
 * Reads the compiled config a build ships. Nitro bundles it as a raw chunk that exports the config module's source as a
 * string, and `.resux/server/config.mjs` is the same module as plain source; both carry `export default <JSON>;`.
 * Returns null when the file is absent or is not in that shape.
 */
export function readShippedConfigFile(file: string): Record<string, any> | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  // A minified chunk writes `const config="..."` with no spaces, so the spacing has to be optional here.
  const wrapped = /const config\s*=\s*("(?:[^"\\]|\\.)*");/.exec(text);
  let source = text;
  if (wrapped) {
    try {
      source = JSON.parse(wrapped[1]) as string;
    } catch {
      return null;
    }
  }
  const body = /export default\s+([\s\S]*?);?\s*$/.exec(source.trim())?.[1];
  if (!body) {
    return null;
  }
  try {
    const parsed = JSON.parse(body);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, any>) : null;
  } catch {
    return null;
  }
}

/** The directory this framework module sits in, or "" when the bundle exposes no module URL. */
export function ownModuleDir(): string {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    return "";
  }
}

/**
 * A deployment keeps its compiled config inside the build output's `server` directory. A project running from its own
 * source tree does not, which is how the two cases are told apart without trusting the working directory.
 */
function isBuildServerDir(dir: string, buildDirs: readonly string[] = [".output", ".resux"]): boolean {
  if (path.basename(dir) !== "server") {
    return false;
  }
  const buildRoot = path.dirname(dir);
  if (buildDirs.includes(path.basename(buildRoot))) {
    return true;
  }
  // A deployment with its own build directory cannot name that directory to itself: the only place its name is recorded is
  // the artifact. So an undeclared directory is read as a build output only when it carries what a build writes and
  // nothing else does - a compiled config in the exact shape the build emits, beside the report or the bundle it wrote.
  // That is narrower than "looks like a build": a project's own module is not a compiled config, and a directory without
  // the report or the bundle is source. Widening this again is how a build came to overwrite a project's own file.
  //
  // Why this trade and not the strict one: requiring a declared name here made every deployment with a custom build
  // directory fall back to the default policy without saying so, which is weaker scanning than the project configured -
  // the fail-open this file exists to prevent. What this reading costs is a source folder that reproduces a build
  // output's layout exactly, which no project arrives at by accident. Between a risk that needs a coincidence and a cost
  // that lands on every deployment, this takes the coincidence.
  const artifact = existsSync(path.join(buildRoot, "halal-report.json"))
    || existsSync(path.join(dir, "index.mjs"))
    || existsSync(path.join(dir, "chunks"));
  if (!artifact) {
    return false;
  }
  for (const candidate of [path.join(dir, "config.mjs"), path.join(dir, "chunks", "raw", "config.mjs")]) {
    if (existsSync(candidate) && readShippedConfigFile(candidate) !== null) {
      return true;
    }
  }
  return false;
}

/** The compiled config files a build server directory holds, in the order they are tried. */
function shippedConfigFilesIn(serverDir: string): string[] {
  // The build's own copy comes first, in every output directory. That copy is the one with the policy folded in from
  // `resux.halal.config.ts`; Nitro's raw chunk is the project's config module as Nitro bundled it, and it never carries
  // that folded policy. Reading the raw chunk first is how a documented setting such as
  // `halalAI.runtimeScanMaxCharacters` did nothing in a server started from `.output`.
  return [path.join(serverDir, "config.mjs"), path.join(serverDir, SHIPPED_CONFIG_RELATIVE)];
}

/**
 * What a deployment's own directory says about the policy. `unreadable` means the module is inside a build output whose
 * compiled config is missing or not in the shape a build writes: that is a broken artifact, not a reason to fall back to
 * the defaults, so the caller refuses instead.
 */
export type ShippedConfigLookup =
  | { kind: "none" }
  | { kind: "found"; file: string; config: Record<string, any> }
  | { kind: "unreadable"; file: string };

/**
 * The config a deployment ships, found from the framework module itself and not from the working directory. When the
 * module sits inside `.output/server` or `.resux/server`, that build's config is the project's policy, whatever
 * directory the host started the process in. `none` means a source tree, where the project's own config is the policy.
 */
export function findShippedConfigFromModule(
  moduleDir: string = ownModuleDir(),
  buildDirs: readonly string[] = [".output", ".resux"],
): ShippedConfigLookup {
  if (!moduleDir) {
    return { kind: "none" };
  }
  let dir = moduleDir;
  for (let depth = 0; depth < 10; depth += 1) {
    if (isBuildServerDir(dir, buildDirs)) {
      const files = shippedConfigFilesIn(dir);
      for (const file of files) {
        const config = readShippedConfigFile(file);
        if (config) {
          return { kind: "found", file, config };
        }
      }
      return { kind: "unreadable", file: files[0] };
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return { kind: "none" };
}

/**
 * Writes the policy a build folded into `<buildDir>/server/config.mjs` beside the Nitro output as well.
 *
 * The build folds the policy from `resux.halal.config.ts` into its own compiled config, but Nitro bundles a copy of the
 * project's config module into `.output/server/chunks/raw/config.mjs`, and that copy is made from the project's file, so
 * it never carries the folded policy. A server started from `.output` read that copy and enforced the defaults: a
 * project that set `halalAI.runtimeScanMaxCharacters` still refused bodies at 500,000 characters. Writing the same
 * compiled config beside the Nitro output leaves the artifact with one policy, in both places, so whichever copy a
 * deployment reads says the same thing.
 */
export function mirrorFoldedPolicyIntoBuiltOutput(appRoot: string, outDir: string): string | null {
  const source = path.join(outDir, "server", "config.mjs");
  if (!existsSync(source)) {
    return null;
  }
  // Every build output this build produced gets the same compiled config: the Nitro output when there is one, and the
  // configured build directory when the bundle itself was written there. Writing only into `.output` left a project with
  // `buildDir: ".build-out"` and no `.output` with nothing mirrored at all, so the server it started read the defaults.
  const sourceDir = path.resolve(path.dirname(source));
  // Only the directories this build produced: the build directory it wrote to, and the Nitro output. Nothing found by
  // looking inside a directory, because that is how a build came to overwrite a project's own src/server/config.mjs.
  const produced = [path.resolve(outDir, "server"), path.resolve(appRoot, ".output", "server")];
  for (const serverDir of produced) {
    if (serverDir !== path.resolve(outDir, "server") && serverDir !== path.resolve(appRoot, ".output", "server")) {
      throw new Error(
        `[resux-halal-core] The build was asked to write its compiled policy into ${serverDir}, which is not a build directory it produced. Refusing rather than shipping a policy that reaches nothing.`,
      );
    }
  }
  const targets = produced.filter((serverDir) => existsSync(serverDir) && serverDir !== sourceDir);
  if (targets.length === 0) {
    return null;
  }
  let first: string | null = null;
  for (const serverDir of targets) {
    const target = path.join(serverDir, "config.mjs");
    try {
      writeFileSync(target, readFileSync(source, "utf8"));
      first = first ?? target;
    } catch (error) {
      // Two policies that disagree are the defect this exists to prevent, and a deployment would enforce whichever copy
      // it found. A build that cannot write this is a build that must not ship.
      throw new Error(
        `[resux-halal-core] The build could not write the compiled policy into the build output at ${target} (${error instanceof Error ? error.message : String(error)}). A deployment reads its policy from that copy, so this build must not ship.`,
      );
    }
  }
  return first;
}

/** Every directory under the app root that could be a build output, default names first. */
export function declaredBuildDirs(appRoot: string): string[] {
  const dirs = [".output", ".resux"];
  const configured = readProjectBuildDir(appRoot);
  if (configured && !dirs.includes(configured)) {
    dirs.push(configured);
  }
  return dirs;
}

function candidateBuildDirs(appRoot: string): string[] {
  const found: string[] = [];
  for (const name of [".output", ".resux"]) {
    if (existsSync(path.join(appRoot, name, "server"))) {
      found.push(name);
    }
  }
  const configured = readProjectBuildDir(appRoot);
  if (configured && !found.includes(configured) && existsSync(path.join(appRoot, configured, "server"))) {
    found.push(configured);
  }
  // Nothing is discovered by looking inside a directory: a build directory is one the project declared, in the default
  // names or in its own config. Anything else is source, and reading source as a build output both weakened the policy a
  // deployment enforced and let a build overwrite a file the project wrote.
  return found;
}

/**
 * The build output that sits above this module, if any. A deployment installs the framework under its own
 * `node_modules`, so the module is not *inside* the build output and `findShippedConfigFromModule` finds nothing; the
 * output is one of the directories above it. Without this, the policy a deployment enforces depended on the directory
 * the host happened to start the process in: `process.cwd()` became the app root, and a server started anywhere else
 * read no config at all and scanned on the framework defaults, silently ignoring every key the project set - including
 * `halalAI.runtimeScanMaxCharacters`, which then refused large responses at the default ceiling.
 */
export function findBuildOutputAboveModule(
  moduleDir: string,
  buildDirs: readonly string[] = [".output", ".resux"],
): ShippedConfigLookup {
  if (!moduleDir) {
    return { kind: "none" };
  }
  let dir = moduleDir;
  for (let depth = 0; depth < 12; depth += 1) {
    // The application root is the directory that owns a `node_modules`. Only there can a build output belong to the
    // app: a `.output` or `.resux` beside the framework's own source is the framework's, not the deployment's, and a
    // repository that has one must not be read as a deployment.
    if (path.basename(dir) === "node_modules") {
      const appRoot = path.dirname(dir);
      // The default names, then the directory the project's own config names, then any child that has the shape of a
      // build output. A project that builds into `.build-out` keeps its policy there, and reading only the default names
      // found nothing and fell back to the framework defaults - silently scanning with weaker settings than the project
      // asked for, which is worse than refusing.
      for (const buildDir of buildDirs) {
        const serverDir = path.join(appRoot, buildDir, "server");
        if (!existsSync(serverDir)) {
          continue;
        }
        const files = shippedConfigFilesIn(serverDir);
        const present = files.filter((file) => existsSync(file));
        for (const file of present) {
          const config = readShippedConfigFile(file);
          if (config) {
            return { kind: "found", file, config };
          }
        }
        // Two states look alike from here and mean opposite things, so they are told apart by whether the file is there.
        // No config file at all: a project with no resux.config.ts never gets one written, and a build that is still
        // running has not written its copy yet. That is "no policy here" - the module is installed beside the output, not
        // inside it, so the project's own config, when it has one, is still the policy, and a project without one runs on
        // the defaults. Refusing that state broke every build of an app with no config.
        // A config file that is there and cannot be read: a finished output whose copy is corrupt or unreadable. That is
        // a broken artifact, and running on defaults would silently drop the policy the project shipped, so it refuses.
        if (present.length === 0) {
          return { kind: "none" };
        }
        return { kind: "unreadable", file: present[0] };
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return { kind: "none" };
}

/**
 * The build output a module is part of, when it is part of one: the directory that owns the `server` directory the
 * module sits under. `.output` and `.resux` are only the two names a build uses by default - a project that sets
 * `buildDir: ".build-out"` gets its bundle and its report there instead, and a start has to look where the build wrote.
 * The `server` directory has to look like a bundle (`index.mjs` or `chunks/`), not like the project's own `server/`
 * routes directory, so a source tree is never read as a build output.
 */
export function findBuildRootFromModule(
  moduleDir: string = ownModuleDir(),
  buildDirs: readonly string[] = [".output", ".resux"],
): string | null {
  if (!moduleDir) {
    return null;
  }
  let dir = moduleDir;
  for (let depth = 0; depth < 12; depth += 1) {
    // Only a directory the project declared is a build output, never one that merely looks like one.
    if (isBuildServerDir(dir, buildDirs)) {
      return path.dirname(dir);
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return null;
}

function looksLikeBuildServerDirectory(serverDir: string): boolean {
  return existsSync(path.join(serverDir, "index.mjs")) || existsSync(path.join(serverDir, "chunks"));
}

/** An app root is a directory that has a build output beside it: the default names, or the one its config sets. */
function looksLikeApplicationRoot(appRoot: string): boolean {
  return existsSync(path.join(appRoot, ".output"))
    || existsSync(path.join(appRoot, ".resux"))
    || readProjectBuildDir(appRoot) !== null;
}

/**
 * The `buildDir` a project's own config names, for the case where no artifact is readable - a deployment that ships the
 * source config beside its output. Read as text, the same way `resux build` reads it, because this runs during server
 * startup and cannot import a project module.
 */
export function readProjectBuildDir(appRoot: string): string | null {
  for (const name of ["resux.config.ts", "resux.config.mjs", "resux.config.js"]) {
    let source: string;
    try {
      source = readFileSync(path.join(appRoot, name), "utf8");
    } catch {
      continue;
    }
    const configured = /buildDir\s*:\s*["'`]([^"'`]+)["'`]/.exec(source)?.[1]?.trim();
    if (configured) {
      return configured;
    }
  }
  return null;
}

/**
 * The application root a deployment belongs to, found from the module's own location rather than from the working
 * directory. A production server started from anywhere - a supervisor, a container WORKDIR, an absolute path - has to
 * find the report and the policy its own build wrote, and both live under the app root, not under wherever the host
 * happened to start the process.
 */
export function findApplicationRootFromModule(moduleDir: string = ownModuleDir()): string | null {
  if (!moduleDir) {
    return null;
  }
  const buildRoot = findBuildRootFromModule(moduleDir);
  if (buildRoot) {
    return path.dirname(buildRoot);
  }
  let dir = moduleDir;
  for (let depth = 0; depth < 12; depth += 1) {
    if (path.basename(dir) === "node_modules") {
      const appRoot = path.dirname(dir);
      if (looksLikeApplicationRoot(appRoot)) {
        return appRoot;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return null;
}

/**
 * The build directory a deployment's report lives in: the one its own shipped config names, and the default when it
 * names none. Read from the artifact, so a project with a custom `buildDir` is not asked for a `.resux` it never wrote.
 */
export function resolveBuildDirFromShippedConfig(appRoot: string, moduleDir: string = ownModuleDir()): string {
  const buildRoot = findBuildRootFromModule(moduleDir, declaredBuildDirs(appRoot));
  const serverDirs = buildRoot
    ? [path.join(buildRoot, "server")]
    : [path.join(appRoot, ".output", "server"), path.join(appRoot, ".resux", "server")];
  for (const serverDir of serverDirs) {
    if (!existsSync(serverDir)) {
      continue;
    }
    for (const file of shippedConfigFilesIn(serverDir)) {
      const config = readShippedConfigFile(file);
      const configured = typeof config?.buildDir === "string" ? config.buildDir.trim() : "";
      if (configured) {
        return path.resolve(appRoot, configured);
      }
      if (config) {
        break;
      }
    }
  }
  // No artifact names a directory. The project's own config is the next thing that knows: a project that builds into
  // `.build-out` records it there, and a deployment may ship the source config beside its output. Without either, the
  // default is where a build that names nothing writes its report.
  const fromProject = readProjectBuildDir(appRoot);
  if (fromProject) {
    return path.resolve(appRoot, fromProject);
  }
  return path.join(appRoot, ".resux");
}

/** The build directories a project keeps in its own root, tried only when there is no source config to read. */
function shippedConfigCandidates(appRoot: string): string[] {
  return [
    path.join(appRoot, ".output", "server", SHIPPED_CONFIG_RELATIVE),
    path.join(appRoot, ".resux", "server", "config.mjs"),
  ];
}

function loadShippedMainConfig(appRoot: string): Record<string, any> | null {
  for (const candidate of shippedConfigCandidates(appRoot)) {
    if (!existsSync(candidate)) {
      continue;
    }
    const config = readShippedConfigFile(candidate);
    if (config) {
      return config;
    }
  }
  return null;
}

export interface ProjectPolicyOptions {
  /** The directory the framework module sits in. Only tests set this, to place the module inside a deployment. */
  moduleDir?: string;
}

export async function loadProjectPolicy(
  appRoot: string,
  options: ProjectPolicyOptions = {},
): Promise<ResuxHalalPolicy> {
  const policy: ResuxHalalPolicy = {};

  // A config that exists and cannot be loaded throws here, and the caller must refuse: the dedicated
  // resux.halal.config.ts path below has always rethrown, and the main config now follows the same rule.
  const hasSourceConfig = ["resux.config.ts", "resux.config.js", "resux.config.mjs"].some((name) => existsSync(path.join(appRoot, name)));
  // A deployment resolves its policy from the compiled copy the build shipped, found from where this module sits, and
  // reads nothing else: not a config lying in the working directory, not a dedicated halal file, not a .env. Halal
  // cannot be weakened by where the host started the process. A source tree keeps reading the project's own config.
  const moduleDir = options.moduleDir ?? ownModuleDir();
  const buildDirs = declaredBuildDirs(appRoot);
  const shippedFromModule = findShippedConfigFromModule(moduleDir, buildDirs);
  // A module installed under the deployment's own `node_modules` is not inside the build output; the output is above
  // it. Look there before deciding the project has no config, so a deployment enforces its own policy wherever the
  // process was started from. A project that still has its own config is running from source, and that config stays
  // the policy: a stale `.output` left in the project root must not outrank the file the developer is editing.
  const shipped = shippedFromModule.kind === "none" && !hasSourceConfig
    ? findBuildOutputAboveModule(moduleDir, buildDirs)
    : shippedFromModule;
  if (shipped.kind === "unreadable") {
    throw new Error(
      `[resux-halal-core] Halal policy could not be read from the config this build shipped at ${shipped.file}. A deployment has no resux.config, so that file is the only copy of the policy: the build output is incomplete or corrupt, and running on the defaults would drop every category the project hardened. Rebuild the site.`,
    );
  }
  const deployed = shipped.kind === "found";
  let mainConfig: Record<string, any>;
  if (shipped.kind === "found") {
    mainConfig = shipped.config;
  } else {
    loadProjectDotEnv(appRoot);
    mainConfig = hasSourceConfig
      ? await loadMainResuxConfig(appRoot)
      : (loadShippedMainConfig(appRoot) ?? {});
  }
  if (mainConfig.halalAI) {
    policy.halalAI = mainConfig.halalAI;
  }
  if (mainConfig.projectType) {
    policy.projectType = mainConfig.projectType;
  }

  // A deployment never reads a halal file from disk: the build folded it into the compiled config, so a file placed
  // next to the running process cannot change the policy.
  const possiblePaths = deployed
    ? []
    : [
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
