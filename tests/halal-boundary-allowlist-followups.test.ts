import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

const status = (text: string) =>
  evaluateRules(
    { routes: [], pages: [], components: [], metadata: {}, envNames: [], dependencies: {}, i18nWords: [], contentTexts: [{ file: "x", text }], endpoints: [] },
    { projectType: "website" },
  ).status;

describe("glued suffix needs a real boundary", () => {
  it("does not flag a longer all-caps word that starts with stem and suffix", () => {
    expect(status("ZINAAPPENDIX")).toBe("allowed");
    expect(status("zinaappendix")).toBe("allowed");
  });
  it.each(["ZINAAPP", "zinaappPortal", "zinaapp", "ZINAAPP_PAGE"])("still flags %s", (text) => {
    expect(status(text)).not.toBe("allowed");
  });
});

describe("leetspeak keeps the camelCase boundary", () => {
  it.each(["getR1baQuote", "getRibaQuote"])("flags %s", (text) => {
    expect(status(text)).not.toBe("allowed");
  });
  it("still passes Guariba", () => {
    expect(status("Guariba")).toBe("allowed");
  });
});

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-allow2-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const data = JSON.stringify(["Casino", "Jackpot"]);
const run = (root: string) => evaluateRules(scanProject(root), { projectType: "website" });
const allow = (entry: Record<string, string>) => JSON.stringify({ files: [{ sha256: sha(data), reason: "Place names from a public list", ...entry }] });

describe("allowlist paths and metadata", () => {
  it.each(["assets/./cities.json", "assets//cities.json", "./assets/cities.json"])("accepts %s as assets/cities.json", async (p) => {
    const root = await project({ "assets/cities.json": data, "resux.halal-allow.json": allow({ path: p }) });
    const report = run(root);
    expect(report.status).toBe("allowed");
    expect(report.allowedDataFiles?.[0]?.path).toBe("assets/cities.json");
  });

  it("rejects a path with a parent segment even when it resolves inside the project", async () => {
    const root = await project({ "assets/cities.json": data, "resux.halal-allow.json": allow({ path: "other/../assets/cities.json" }) });
    const report = run(root);
    expect(report.status).toBe("blocked");
    expect(report.allowedDataFiles).toBeUndefined();
  });

  it("does not scan the allowlist's own path and reason text", async () => {
    const root = await project({
      "assets/casino-cities.json": data,
      "resux.halal-allow.json": allow({ path: "assets/casino-cities.json", reason: "City names include Casino and Baccarat" }),
    });
    expect(run(root).status).toBe("allowed");
  });

  it("still scans an allowlist file that is not valid", async () => {
    const root = await project({ "resux.halal-allow.json": '{"note": "online casino"' });
    expect(run(root).status).toBe("blocked");
  });
});
