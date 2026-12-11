import { describe, expect, it } from "vitest";
import { withResuxGeneratedPlugins } from "../src/nitro-handler-upgrade.js";

const OLD_CONFIG = `import { defineNitroConfig } from "nitropack/config";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

function getServerPlugins(): string[] {
  return [];
}

export default defineNitroConfig({
  scanDirs: [".resux-nitro", "server"],
  plugins: getServerPlugins(),
});
`;

describe("generated Halal guard plugin registration", () => {
  it("registers the generated plugin in a config that lists only server plugins", () => {
    const updated = withResuxGeneratedPlugins(OLD_CONFIG);
    expect(updated).toContain("plugins: [...getResuxGeneratedPlugins(), ...getServerPlugins()],");
    // The whole list, not one entry: an addition that displaced the Halal guard would still have left a substring
    // match somewhere in the file and passed.
    expect(updated).toContain('".resux-nitro/plugins/resux-halal-guard.ts"');
    expect(updated).toContain('".resux-nitro/plugins/resux-public-range.ts"');
    expect(updated.indexOf("function getResuxGeneratedPlugins")).toBeLessThan(updated.indexOf("export default"));
  });

  it("is idempotent", () => {
    const once = withResuxGeneratedPlugins(OLD_CONFIG);
    expect(withResuxGeneratedPlugins(once)).toBe(once);
  });

  it("leaves a config with custom plugins alone", () => {
    const custom = OLD_CONFIG.replace("plugins: getServerPlugins(),", 'plugins: ["./my-plugin.ts"],');
    expect(withResuxGeneratedPlugins(custom)).toBe(custom);
  });
});
