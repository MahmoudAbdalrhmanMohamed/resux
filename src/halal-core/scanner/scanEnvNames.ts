import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { readScanInputOrNull } from "./readErrors.js";

export function scanEnvNames(appRoot: string): string[] {
  const envNames = new Set<string>();

  const files = readScanInputOrNull(appRoot, "the project folder could not be listed", () => readdirSync(appRoot))
    ?.filter(file => file.startsWith(".env"));
  if (!files) {
    return [];
  }
  for (const file of files) {
    const fullPath = path.join(appRoot, file);
    if (!existsSync(fullPath)) {
      continue;
    }
    const content = readScanInputOrNull(fullPath, "the env file could not be read", () => readFileSync(fullPath, "utf8"));
    if (content === null) {
      continue;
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
