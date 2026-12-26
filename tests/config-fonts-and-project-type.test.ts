import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import fontsModule from "../src/fonts/index.ts";
import { validatePolicyConfig } from "../src/halal-core/config.ts";

// The same reader, applied to the four fields the audit left open. Each of these used to be read with `===` or a cast
// somewhere downstream of the module that acts on it, so a typo was a different value rather than an error: a provider
// typo sent the font request to Google, a strategy typo vanished from the grouping that keys families by strategy, a
// scan switch typo chose the other switch's default, and a projectType typo silently lost the education exemption.
//
// Three rows per fixed-set field: the accepted value passes, an unknown one stops the build naming the field, the value
// and the set, and an absent one takes the default. projectType is an open vocabulary, so its row is a warning.

type SetupResult = { runtimeConfig?: any };

async function runFonts(options: Record<string, unknown>): Promise<SetupResult> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-fonts-typo-"));
  const result: SetupResult = {};
  try {
    await fontsModule.setup(options as any, {
      rootDir: root,
      addVitePlugin: () => {},
      addHead: () => {},
      hook: () => {},
      extendRuntimeConfig: (payload: any) => {
        result.runtimeConfig = payload;
      },
    } as any);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  return result;
}

async function fontsError(options: Record<string, unknown>): Promise<string> {
  try {
    await runFonts(options);
    return "";
  } catch (error) {
    return (error as Error).message;
  }
}

describe("fonts values with a fixed accepted set", () => {
  it("fonts.strategy: accepted, unknown, absent", async () => {
    const accepted = await runFonts({ strategy: "lazy", families: [{ name: "Inter" }] });
    expect(accepted.runtimeConfig.public.fonts.strategy).toBe("lazy");
    expect(accepted.runtimeConfig.public.fonts.familyConfigs[0].strategy).toBe("lazy");

    const message = await fontsError({ strategy: "lazi", families: [{ name: "Inter" }] });
    expect(message).toContain('fonts.strategy "lazi"');
    expect(message).toContain('"eager", "preload", "lazy"');

    const absent = await runFonts({ families: [{ name: "Inter" }] });
    expect(absent.runtimeConfig.public.fonts.strategy).toBe("preload");
    expect(absent.runtimeConfig.public.fonts.familyConfigs[0].strategy).toBe("preload");
  });

  it("fonts.families[].strategy: accepted, unknown, absent", async () => {
    const accepted = await runFonts({ families: [{ name: "Inter", strategy: "eager" }] });
    expect(accepted.runtimeConfig.public.fonts.familyConfigs[0].strategy).toBe("eager");

    const message = await fontsError({ families: [{ name: "Inter", strategy: "egar" }] });
    expect(message).toContain('fonts.families["Inter"].strategy "egar"');
    expect(message).toContain('"eager", "preload", "lazy"');

    const absent = await runFonts({ families: [{ name: "Inter" }] });
    expect(absent.runtimeConfig.public.fonts.familyConfigs[0].strategy).toBe("preload");
  });

  it("fonts.families[].provider: accepted, unknown, absent", async () => {
    const accepted = await runFonts({ families: [{ name: "Brand", provider: "local", src: ["./brand.woff2"] }] });
    expect(accepted.runtimeConfig.public.fonts.provider).toBe("local");

    const message = await fontsError({ families: [{ name: "Inter", provider: "googel" }] });
    expect(message).toContain('fonts.families["Inter"].provider "googel"');
    expect(message).toContain('"google", "local", "remote"');

    const absent = await runFonts({ families: [{ name: "Brand", src: ["./brand.woff2"] }] });
    expect(absent.runtimeConfig.public.fonts.provider).toBe("local");
  });

  it("fonts.providers keys: accepted, unknown, absent", async () => {
    expect(await fontsError({ providers: { google: false, bunny: true } })).toBe("");

    const message = await fontsError({ providers: { googel: false } });
    expect(message).toContain('fonts.providers key "googel"');
    expect(message).toContain('"google", "bunny", "fontshare", "fontsource", "local"');

    expect(await fontsError({})).toBe("");
  });

  it("fonts.families[].display: accepted, unknown, absent", async () => {
    const accepted = await runFonts({ families: [{ name: "Inter", display: "optional" }] });
    expect(accepted.runtimeConfig.public.fonts.families).toContain("Inter");

    const message = await fontsError({ families: [{ name: "Inter", display: "optinal" }] });
    expect(message).toContain('fonts.families[].display "optinal"');
    expect(message).toContain('"auto", "block", "swap", "fallback", "optional"');

    const absent = await runFonts({ families: [{ name: "Inter" }] });
    expect(absent.runtimeConfig.public.fonts.families).toContain("Inter");
  });

  it("fonts.scan.onError: accepted, unknown, absent", async () => {
    expect(await fontsError({ scan: { onError: "error" } })).toBe("");
    const message = await fontsError({ scan: { onError: "eror" } });
    expect(message).toContain('fonts.scan.onError "eror"');
    expect(message).toContain('"error", "warn"');
    expect(await fontsError({})).toBe("");
  });

  it("fonts.scan.onLicenceMissing: accepted, unknown, absent", async () => {
    expect(await fontsError({ scan: { onLicenceMissing: "warn" } })).toBe("");
    const message = await fontsError({ scan: { onLicenceMissing: "skipp" } });
    expect(message).toContain('fonts.scan.onLicenceMissing "skipp"');
    expect(message).toContain('"error", "warn", "skip"');
    expect(await fontsError({})).toBe("");
  });
});

describe("halal projectType", () => {
  it("reports a value one edit from an exempt type, naming the value, the type it is near, and the five", () => {
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (message: string) => warnings.push(String(message));
    try {
      const policy = validatePolicyConfig({ projectType: "educaton" } as any);
      expect(policy.projectType).toBe("educaton");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('"projectType" is "educaton"');
      expect(warnings[0]).toContain('one edit from "education"');
      expect(warnings[0]).toContain("education, news, recovery, academic, cybersecurity_training");
      expect(warnings[0]).toContain("the exemption does not apply");
    } finally {
      console.warn = warn;
    }
  });

  it("reports a near miss against a multi-word member of the set", () => {
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (message: string) => warnings.push(String(message));
    try {
      validatePolicyConfig({ projectType: "cybersecurty_training" } as any);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('"cybersecurty_training"');
      expect(warnings[0]).toContain('one edit from "cybersecurity_training"');
    } finally {
      console.warn = warn;
    }
  });

  it("says nothing for a type that carries the exemption, for no type at all, or for another word entirely", () => {
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (message: string) => warnings.push(String(message));
    try {
      expect(validatePolicyConfig({ projectType: "education" } as any).projectType).toBe("education");
      validatePolicyConfig({} as any);
      // A project that names another kind of site never wanted the exemption, so it is not told it lost one.
      expect(validatePolicyConfig({ projectType: "ecommerce" } as any).projectType).toBe("ecommerce");
      expect(validatePolicyConfig({ projectType: "website" } as any).projectType).toBe("website");
      expect(warnings).toHaveLength(0);
    } finally {
      console.warn = warn;
    }
  });
});
