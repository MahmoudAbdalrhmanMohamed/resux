import { describe, expect, it } from "vitest";
import { resolveResuxConfig } from "../src/core/config.ts";

// Every framework-level value with a fixed accepted set goes through one reader, and a value the build cannot act on
// stops it naming the value and the set. Before this, each of these was read with `===` somewhere and quietly given the
// default on a miss: a package meant for the browser was bundled for the server, an RTL site rendered LTR, and a
// malformed compatibilityDate moved Nitro's behaviour without a word.
//
// Three rows per field: the accepted value passes, an unknown one stops the build naming the value and the set, and an
// absent one takes the default.

const accepts = (input: Record<string, unknown>) => () => resolveResuxConfig(input);
const messageOf = (input: Record<string, unknown>) => {
  try {
    resolveResuxConfig(input);
    return "";
  } catch (error) {
    return (error as Error).message;
  }
};

describe("a value with a fixed accepted set", () => {
  it("i18n.strategy: accepted, unknown, absent", () => {
    expect(accepts({ i18n: { strategy: "no_prefix", locales: [{ code: "en" }] } })).not.toThrow();
    const message = messageOf({ i18n: { strategy: "no-prefix", locales: [{ code: "en" }] } });
    expect(message).toContain('i18n.strategy "no-prefix"');
    expect(message).toContain('"prefix_except_default", "prefix", "no_prefix"');
    expect(accepts({ i18n: { locales: [{ code: "en" }] } })).not.toThrow();
  });

  it("i18n.locales[].dir: accepted, unknown, absent", () => {
    expect(accepts({ i18n: { locales: [{ code: "ar", dir: "rtl" }] } })).not.toThrow();
    const message = messageOf({ i18n: { locales: [{ code: "ar", dir: "rtl2" }] } });
    expect(message).toContain('i18n.locales[].dir for "ar"');
    expect(message).toContain('"ltr", "rtl"');
    expect(accepts({ i18n: { locales: [{ code: "ar" }] } })).not.toThrow();
  });

  it("packages.mode: accepted, unknown, absent", () => {
    expect(accepts({ packages: { mode: { somepkg: "clientOnly" } } })).not.toThrow();
    const message = messageOf({ packages: { mode: { somepkg: "clientonly" } } });
    expect(message).toContain('packages.mode["somepkg"] "clientonly"');
    expect(message).toContain('"ssr", "clientOnly", "serverOnly", "progressive"');
    expect(accepts({ packages: { lazy: true } })).not.toThrow();
  });

  it("compatibilityDate: a real date passes, an impossible one stops the build, absent takes the default", () => {
    expect(resolveResuxConfig({ compatibilityDate: "2026-02-28" }).compatibilityDate).toBe("2026-02-28");
    for (const value of ["2026-5-20", "2026-13-01", "2026-02-30", "yesterday"]) {
      const message = messageOf({ compatibilityDate: value });
      expect(message).toContain(`compatibilityDate "${value}"`);
      expect(message).toContain("YYYY-MM-DD");
    }
    expect(resolveResuxConfig({}).compatibilityDate).toBe("2026-05-20");
  });
});
