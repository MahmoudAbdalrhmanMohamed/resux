import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ResuxHalalPolicy } from "../config.js";

/**
 * The name a review approval is bound to.
 *
 * A configured `projectName` wins. Otherwise the package.json name, otherwise the
 * project directory name. The requesting side writes this name into the review
 * request and the verifying side compares it against the approval, so both must
 * compute it the same way on both machines; it never comes from a page title,
 * which is shared by every scaffold and can change with copy edits.
 */
export function resolveProjectName(
  appRoot: string,
  policy: Pick<ResuxHalalPolicy, "projectName"> = {},
): string | undefined {
  const configured = policy.projectName?.trim();
  if (configured) {
    return configured;
  }

  try {
    const packageJsonPath = path.join(appRoot, "package.json");
    if (existsSync(packageJsonPath)) {
      const parsed = JSON.parse(readFileSync(packageJsonPath, "utf8")) as { name?: unknown };
      if (typeof parsed.name === "string" && parsed.name.trim().length > 0) {
        return parsed.name.trim();
      }
    }
  } catch {
    // A missing or unreadable package.json falls through to the directory name.
  }

  const directoryName = path.basename(path.resolve(appRoot)).trim();
  return directoryName.length > 0 ? directoryName : undefined;
}
