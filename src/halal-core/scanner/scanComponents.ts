import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

export function scanComponents(appRoot: string): string[] {
  const components: string[] = [];
  const compDir = path.join(appRoot, "components");

  if (existsSync(compDir)) {
    try {
      const files = readdirSync(compDir);
      components.push(...files.map(f => f.toLowerCase()));
    } catch (error) {
      // A components directory that cannot be listed is a broken project, not a project without components: every
      // component rule would judge nothing and the build would pass. Same shape as an unreadable source file.
      throw new Error(
        `Cannot scan the components directory at ${compDir}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return components;
}
