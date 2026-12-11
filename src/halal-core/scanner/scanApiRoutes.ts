import { existsSync } from "node:fs";
import path from "node:path";

import { walkFiles } from "./walkFiles.js";

export function scanApiRoutes(appRoot: string): string[] {
  const serverDir = path.join(appRoot, "server");

  if (!existsSync(serverDir)) {
    return [];
  }

  return walkFiles(serverDir)
    .filter((relative) => relative.startsWith("api/") || relative.startsWith("routes/"))
    .map((relative) => relative.replace(/\.(ts|js|mjs|cjs)$/, ""));
}
