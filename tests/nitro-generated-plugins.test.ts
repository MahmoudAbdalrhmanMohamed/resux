import { describe, expect, it } from "vitest";
import { withResuxGeneratedPlugins } from "../src/nitro-handler-upgrade.js";

const LEGACY = `function getResuxGeneratedPlugins(): string[] {
  const file = path.resolve(".resux-nitro/plugins/resux-halal-guard.ts");
  return existsSync(file) ? [file] : [];
}

export default {
  plugins: [...getResuxGeneratedPlugins(), ...getServerPlugins()],
};
`;

const CURRENT = `function getResuxGeneratedPlugins(): string[] {
  const files = ["resux-halal-guard.ts", "resux-public-range.ts"].map((name) => path.resolve(".resux-nitro/plugins", name));
  return files.filter((file) => existsSync(file));
}

export default {
  plugins: [...getResuxGeneratedPlugins(), ...getServerPlugins()],
};
`;

const PLAIN = `export default {
  plugins: getServerPlugins(),
};
`;

const warnings: string[] = [];
const warn = (message: string) => warnings.push(message);

describe("withResuxGeneratedPlugins", () => {
  it("registers the generated plugins in a config that lists only server plugins", () => {
    const result = withResuxGeneratedPlugins(PLAIN, warn);
    expect(result).toContain("getResuxGeneratedPlugins");
    expect(result).toContain("resux-public-range.ts");
    expect(result).toContain("plugins: [...getResuxGeneratedPlugins(), ...getServerPlugins()],");
    expect(warnings).toEqual([]);
  });

  it("upgrades the helper it wrote before ranged requests existed", () => {
    const result = withResuxGeneratedPlugins(LEGACY, warn);
    expect(result).toContain("resux-public-range.ts");
    expect(result).not.toContain('path.resolve(".resux-nitro/plugins/resux-halal-guard.ts")');
    expect(warnings).toEqual([]);
  });

  it("is idempotent: a second run changes nothing", () => {
    const once = withResuxGeneratedPlugins(LEGACY, warn);
    const twice = withResuxGeneratedPlugins(once, warn);
    expect(twice).toBe(once);
    expect(withResuxGeneratedPlugins(twice, warn)).toBe(twice);
  });

  it("leaves a config it has already handled untouched", () => {
    warnings.length = 0;
    expect(withResuxGeneratedPlugins(CURRENT, warn)).toBe(CURRENT);
    expect(warnings).toEqual([]);
  });

  it("recognises the helper an earlier version of this function wrote", () => {
    const earlier = `function getResuxGeneratedPlugins(): string[] {
  return [".resux-nitro/plugins/resux-halal-guard.ts", ".resux-nitro/plugins/resux-public-range.ts"]
    .map((file) => path.resolve(file))
    .filter((file) => existsSync(file));
}

export default {
  plugins: [...getResuxGeneratedPlugins(), ...getServerPlugins()],
};
`;
    warnings.length = 0;
    expect(withResuxGeneratedPlugins(earlier, warn)).toBe(earlier);
    expect(warnings).toEqual([]);
  });

  it("does not clobber a helper the user edited, and says so", () => {
    const edited = CURRENT.replace('["resux-halal-guard.ts", "resux-public-range.ts"]', '["resux-halal-guard.ts"]');
    warnings.length = 0;
    expect(withResuxGeneratedPlugins(edited, warn)).toBe(edited);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("resux-public-range.ts");
    expect(warnings[0]).toContain("served whole");
  });

  it("recognises the helper in a config saved with CRLF line endings", () => {
    // Windows writes these files with CRLF, and the helper spans lines: a config that carries the shipped helper must
    // not be reported as an unrecognised shape there.
    const crlf = CURRENT.replaceAll("\n", "\r\n");
    warnings.length = 0;
    expect(withResuxGeneratedPlugins(crlf, warn)).toBe(crlf);
    expect(warnings).toEqual([]);
  });

  it("keeps a CRLF config's line endings when it adds the helper", () => {
    const plain = PLAIN.replaceAll("\n", "\r\n");
    const updated = withResuxGeneratedPlugins(plain, warn);
    expect(updated).toContain("getResuxGeneratedPlugins");
    expect(updated.replaceAll("\r\n", "")).not.toContain("\n");
  });

  it("does not touch a config that registers no plugins at all", () => {
    const noPlugins = "export default {\n  compatibilityDate: \"2026-05-02\",\n};\n";
    expect(withResuxGeneratedPlugins(noPlugins, warn)).toBe(noPlugins);
  });
});
