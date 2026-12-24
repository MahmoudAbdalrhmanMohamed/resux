import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Adds `siteUrl` to an app's config source, keeping everything already in it.
 *
 * The media endpoints resolve a same-origin source or fallback against the app's own origin, so a check that serves a
 * production build on loopback has to state one. Stating it must not cost the app anything: writing a fresh config over
 * the scaffolded one drops its modules, its head links and its `runtimeConfig.public.appName`, which turns the check into
 * a measurement of an app no user gets - twice today a check passed on that shape.
 *
 * So the insertion is the only change: every non-empty line of the original is still in the result, and this throws if
 * one is missing rather than producing a config that silently lost something.
 */
export function injectSiteUrl(source, siteUrl) {
  const anchor = /export default (defineResuxConfig\(\s*)?\{/;
  if (!anchor.test(source)) {
    throw new Error("the app config does not start with `export default defineResuxConfig({` or `export default {`");
  }
  const inserted = `  siteUrl: ${JSON.stringify(siteUrl)},`;
  const injected = source.replace(anchor, (match, wrapper) => `export default ${wrapper ?? ""}{\n${inserted}`);
  // Compare against the result with the insertion taken back out, so a one-line config - which the insertion splits in
  // two - is not reported as lost when every character of it is still there.
  const withoutInsertion = injected.replace(`\n${inserted}`, "");
  const lost = source
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !withoutInsertion.includes(line));
  if (lost.length > 0) {
    throw new Error(`adding siteUrl would have dropped ${lost.length} line(s) of the app config: ${lost.slice(0, 3).join(" | ")}`);
  }
  return injected;
}

/** What the config on disk carries, so a run says what the app was built with instead of leaving it to be assumed. */
export function describeAppConfig(source) {
  const modules = source.match(/modules:\s*\[([\s\S]*?)\]/);
  const moduleCount = modules ? (modules[1].match(/["'][^"']+["']/g) ?? []).length : 0;
  const headLinks = (source.match(/\{\s*rel:/g) ?? []).length;
  const appName = source.match(/appName:\s*["']([^"']*)["']/)?.[1] ?? null;
  return { moduleCount, headLinks, appName };
}

/**
 * The one way a script tells an app its own origin: read the config it already has, add `siteUrl`, write it back. A
 * project with no config gets one, and the run says which of the two happened and what the config carries afterwards.
 */
export async function applySiteUrlToProject(projectRoot, siteUrl, label) {
  const configPath = path.join(projectRoot, "resux.config.ts");
  const existing = existsSync(configPath) ? await readFile(configPath, "utf8") : null;
  const source = existing === null
    ? `export default defineResuxConfig({ siteUrl: ${JSON.stringify(siteUrl)} });\n`
    : injectSiteUrl(existing, siteUrl);
  await writeFile(configPath, source, "utf8");
  const described = describeAppConfig(source);
  const where = existing === null ? "created" : "kept and extended";
  console.log(
    `[${label}] app config ${where}: siteUrl ${siteUrl}, modules ${described.moduleCount}, head links ${described.headLinks}, appName ${described.appName === null ? "none" : JSON.stringify(described.appName)}`,
  );
  return source;
}
