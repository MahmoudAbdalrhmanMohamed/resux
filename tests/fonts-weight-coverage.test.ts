import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import fontsModule from "../src/fonts/index.js";
import {
  extractFontWeightDeclarations,
  normalizeDeclaredWeight,
  scanDeclaredWeights,
} from "../src/fonts/scan.js";
import { createMockResux } from "./helpers/fonts-fixtures.js";

/**
 * A Google family requested without a `wght` axis is served as one static face at the family's default weight, so every
 * other weight on the page renders at it: measured against the variable face, 700 comes out 2.91% narrower and bold
 * text is not bold. The module therefore asks for the variable range when the family has one, and says so at build time
 * when it cannot, or when the weights an app asks for are not the weights a family serves.
 */
const probe = vi.hoisted(() => ({ range: null as string | null, reachable: true }));

vi.mock("../src/fonts/variable-range.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/fonts/variable-range.js")>();
  return {
    ...actual,
    probeVariableWeightRange: async () => ({ range: probe.range, reachable: probe.reachable }),
  };
});

const roots: string[] = [];

async function appRootWith(css: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-fonts-weights-"));
  roots.push(root);
  await mkdir(path.join(root, "assets"), { recursive: true });
  await writeFile(path.join(root, "assets", "app.css"), css, "utf8");
  return root;
}

function googleHref(headList: Array<{ link?: any[] }>): string {
  const link = (headList[0]?.link ?? []).find((entry) => entry.rel === "stylesheet");
  return String(link?.href ?? "");
}

beforeEach(() => {
  probe.range = null;
  probe.reachable = true;
});

afterEach(async () => {
  vi.restoreAllMocks();
  while (roots.length > 0) {
    await rm(roots.pop() as string, { recursive: true, force: true });
  }
});

describe("declared font weights", () => {
  it("normalizes a single weight, a range and the absolute keywords, and rejects the relative ones", () => {
    expect(normalizeDeclaredWeight("700")).toBe("700");
    expect(normalizeDeclaredWeight(" 100 900 ")).toBe("100..900");
    expect(normalizeDeclaredWeight("bold")).toBe("700");
    expect(normalizeDeclaredWeight("normal")).toBe("400");
    expect(normalizeDeclaredWeight("lighter")).toBeNull();
    expect(normalizeDeclaredWeight("0")).toBeNull();
    expect(normalizeDeclaredWeight("1001")).toBeNull();
  });

  it("reads usage out of the app's CSS but not out of an @font-face block, which declares a face rather than using one", () => {
    const source = [
      "@font-face { font-family: Inter; src: url(a.woff2); font-weight: 300; }",
      "/* font-weight: 900; */",
      ".body { font-weight: 400; }",
      ".title { font-weight: 700; }",
    ].join("\n");
    expect(extractFontWeightDeclarations(source).map((entry) => entry.weight)).toEqual(["400", "700"]);
  });

  it("collects the distinct weights an app asks for across its sources, sorted", async () => {
    const root = await appRootWith(".body { font-weight: 700; } .note { font-weight: 400; }");
    await writeFile(path.join(root, "assets", "more.css"), ".x { font-weight: 700; }", "utf8");
    expect(await scanDeclaredWeights(root)).toEqual(["400", "700"]);
  });
});

describe("google family weight request", () => {
  it("asks for the variable range when the family serves one and no weights are configured", async () => {
    probe.range = "100..900";
    const root = await appRootWith(".body { font-family: Inter, sans-serif; font-weight: 400; }");
    const { headList, resux } = createMockResux();

    await fontsModule.setup({ google: [{ name: "Inter" }] }, { ...resux, rootDir: root } as any);

    expect(googleHref(headList)).toContain("family=Inter:wght@100..900");
  });

  it("keeps the bare family and names what it could not determine when the probe cannot reach Google", async () => {
    probe.reachable = false;
    const root = await appRootWith(".body { font-family: Inter, sans-serif; font-weight: 400; }");
    const { headList, resux } = createMockResux();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await fontsModule.setup({ google: [{ name: "Inter" }] }, { ...resux, rootDir: root } as any);

    expect(googleHref(headList)).toContain("family=Inter&");
    expect(googleHref(headList)).not.toContain("wght@");
    expect(warn.mock.calls.flat().join("\n")).toContain('"Inter" configures no weights and this build could not reach');
  });

  it("warns when a configured family serves a discrete set that does not cover a weight the app asks for", async () => {
    const root = await appRootWith(".body { font-family: Inter, sans-serif; font-weight: 700; }");
    const { resux } = createMockResux();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await fontsModule.setup({ google: [{ name: "Inter", weights: [400] }] }, { ...resux, rootDir: root } as any);

    const message = warn.mock.calls.flat().join("\n");
    expect(message).toContain('"Inter" is configured with weights 400 and the app asks for 700');
  });

  it("says nothing when the configured weights cover what the app asks for", async () => {
    const root = await appRootWith(".body { font-family: Inter, sans-serif; font-weight: 700; }");
    const { resux } = createMockResux();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await fontsModule.setup({ google: [{ name: "Inter", weights: [400, 700] }] }, { ...resux, rootDir: root } as any);

    expect(warn.mock.calls.flat().join("\n")).not.toContain("Inter");
  });
});
