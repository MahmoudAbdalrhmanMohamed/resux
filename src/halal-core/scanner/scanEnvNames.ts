import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { isMissingPathError, unreadableScanInput } from "./readErrors.js";

export function scanEnvNames(appRoot: string): string[] {
  const envNames = new Set<string>();

  try {
    let files: string[];
    try {
      files = readdirSync(appRoot).filter(f => f.startsWith(".env"));
    } catch (error) {
      if (isMissingPathError(error)) {
        return [];
      }
      throw unreadableScanInput(appRoot, "the project folder could not be listed", error);
    }
    for (const file of files) {
      const fullPath = path.join(appRoot, file);
      if (existsSync(fullPath)) {
        let content: string;
        try {
          content = readFileSync(fullPath, "utf8");
        } catch (error) {
          if (isMissingPathError(error)) {
            continue;
          }
          throw unreadableScanInput(fullPath, "the env file could not be read", error);
        }
        const lines = content.split(/\r?\n/);
        for (const line of lines) {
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
    }
  } catch (error) {
    if (isMissingPathError(error)) {
      return Array.from(envNames);
    }
    throw error;
  }

  return Array.from(envNames);
}
