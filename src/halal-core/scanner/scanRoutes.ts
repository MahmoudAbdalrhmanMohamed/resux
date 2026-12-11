import { existsSync } from "node:fs";
import path from "node:path";

import { walkFiles } from "./walkFiles.js";

export function scanRoutes(appRoot: string): string[] {
  const pagesDir = path.join(appRoot, "pages");

  if (!existsSync(pagesDir)) {
    return [];
  }

  return walkFiles(pagesDir).map((relative) =>
    // Convert page file path to route name
    relative
      .replace(/\.(vue|ts|js|jsx|tsx)$/, "")
      .replace(/\/index$/, "")
      .replace(/^index$/, "/"),
  );
}
