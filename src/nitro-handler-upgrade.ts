import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

// Resux versions before the in-process fetch change generated this handler (sha256 of the file, line endings
// normalized to LF). Only a file that matches exactly is replaced, so a handler the user edited is never touched.
const LEGACY_NITRO_HANDLER_HASHES = new Set([
  "1e9bd18b0d1ed2722595f0ef85461bdcaeb14cb78d4f1311964f3c9129376bc3",
]);

export async function upgradeLegacyNitroHandler(file: string, current: string): Promise<boolean> {
  const existing = (await readFile(file, "utf8")).replaceAll("\r\n", "\n");
  const digest = createHash("sha256").update(existing).digest("hex");
  if (!LEGACY_NITRO_HANDLER_HASHES.has(digest)) {
    return false;
  }
  await writeFile(file, current, "utf8");
  return true;
}

// Registers the generated Halal guard plugin in a config that still lists only server/plugins.
export function withResuxGeneratedPlugins(source: string): string {
  if (source.includes("getResuxGeneratedPlugins") || !/^\s*plugins:\s*getServerPlugins\(\),/m.test(source)) {
    return source;
  }
  const helper = `function getResuxGeneratedPlugins(): string[] {
  const file = path.resolve(".resux-nitro/plugins/resux-halal-guard.ts");
  return existsSync(file) ? [file] : [];
}

`;
  const withPlugins = source.replace(/^(\s*)plugins:\s*getServerPlugins\(\),/m, "$1plugins: [...getResuxGeneratedPlugins(), ...getServerPlugins()],");
  return withPlugins.replace(/^export\s+default\s/m, `${helper}export default `);
}
