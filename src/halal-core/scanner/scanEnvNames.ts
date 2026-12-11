import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export function scanEnvNames(appRoot: string): string[] {
  const envNames = new Set<string>();

  // One try/catch around the whole loop used to turn an unreadable .env into an empty list, and an empty list is a
  // clean verdict. A .env in .gitignore is skipped by the content scanner, so this reader is the only one that sees
  // it; a file it cannot read is a file it cannot report on.
  let files: string[];
  try {
    files = readdirSync(appRoot).filter((file) => file.startsWith(".env"));
  } catch (error) {
    throw new Error(
      `[resux-halal-core] Cannot scan ${appRoot}: the project root could not be read to find its env files (${describeError(error)}). `
      + "Halal Core does not report a project whose env names it could not read as clean.",
    );
  }

  for (const file of files) {
    const fullPath = path.join(appRoot, file);
    if (!existsSync(fullPath)) {
      // Listed and then gone: there is no file to read and nothing was left uninspected.
      continue;
    }
    let content: string;
    try {
      content = readFileSync(fullPath, "utf8");
    } catch (error) {
      throw new Error(
        `[resux-halal-core] Cannot scan ${fullPath}: the env file could not be read (${describeError(error)}). `
        + "Halal Core does not skip an env file it cannot read, because the names inside it would never reach the rules.",
      );
    }
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith("#")) {
        const parts = trimmed.split("=");
        const name = parts[0]?.trim();
        if (name) {
          envNames.add(name);
        }
      }
    }
  }

  return Array.from(envNames);
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
