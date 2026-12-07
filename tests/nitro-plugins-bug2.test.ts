import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Resolve the templates from the framework package, not from this test's folder: the same file ships inside the
// package, and the suite has to pass against an installed copy too.
// RESUX_PACKAGE is set when the suite runs against an installed package; import.meta.resolve alone can land on the
// host project's own package.json (a package can always import itself by name), which has no templates/.
const packageRoot =
  process.env.RESUX_PACKAGE ?? path.dirname(fileURLToPath(import.meta.resolve("resuxjs/package.json")));

describe("bug 2: nitro server plugins bundling", () => {
  it("nitro.config.ts in templates/default does not ignore server/plugins and bundles them", async () => {
    const configPath = path.join(packageRoot, "templates/default/nitro.config.ts");
    const content = await readFile(configPath, "utf8");

    // The ignore must be narrowed so it only excludes top-level Resux plugins, NOT server/plugins
    expect(content).not.toMatch(/ignore:\s*\[[^\]]*["']plugins\/\*\*["']/);
    // It should explicitly target ./plugins/** or narrow the ignore
    expect(content).toMatch(/["']\.\/plugins\/\*\*["']|["']\^\/?plugins\/["']/);

    // It should include server/plugins or scan server
    const hasServerPlugins = content.includes("server/plugins") || content.includes('"server"');
    expect(hasServerPlugins).toBe(true);
  });
});
