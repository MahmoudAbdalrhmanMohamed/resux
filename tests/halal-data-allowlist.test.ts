import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import { generateHalalReport } from "../src/halal-core/report/generateHalalReport.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-allow-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const cities = JSON.stringify({ cities: ["Casino", "Baccarat", "Jackpot", "Roulette", "Riba"] });
const run = (root: string) => evaluateRules(scanProject(root), { projectType: "website" });
const allow = (entries: unknown[]) => JSON.stringify({ files: entries });
const goodEntry = { path: "assets/cities.json", sha256: sha(cities), reason: "City names from a public geography list" };

describe("Halal Core data allowlist", () => {
  it("blocks a city list without an allowlist", async () => {
    const root = await project({ "assets/cities.json": cities });
    expect(run(root).status).toBe("blocked");
  });

  it("skips the listed file and names it in the report", async () => {
    const root = await project({ "assets/cities.json": cities, "resux.halal-allow.json": allow([goodEntry]) });
    const report = run(root);
    expect(report.status).toBe("allowed");
    expect(report.allowedDataFiles).toEqual([{ path: "assets/cities.json", sha256: sha(cities), reason: goodEntry.reason }]);
  });

  it("scans the file again when one byte changes", async () => {
    const root = await project({ "assets/cities.json": `${cities} `, "resux.halal-allow.json": allow([goodEntry]) });
    const report = run(root);
    expect(report.status).toBe("blocked");
    expect(report.allowlistNotes?.[0]?.path).toBe("assets/cities.json");
  });

  it("does not let an allowlist hide haram content in other files", async () => {
    const root = await project({
      "assets/cities.json": cities,
      "pages/index.vue": "<template><p>Join our online casino</p></template>",
      "resux.halal-allow.json": allow([goodEntry]),
    });
    expect(run(root).status).toBe("blocked");
  });

  it.each([
    ["a code file", { path: "pages/index.vue" }],
    ["a text file", { path: "assets/notes.txt" }],
    ["a wildcard", { path: "assets/*.json" }],
    ["a parent path", { path: "../assets/cities.json" }],
    ["a missing reason", { reason: "short" }],
    ["a bad hash", { sha256: "abc" }],
  ])("rejects %s", async (_name, patch) => {
    const root = await project({
      "assets/cities.json": cities,
      "pages/index.vue": "<template><p>casino</p></template>",
      "assets/notes.txt": "casino",
      "resux.halal-allow.json": allow([{ ...goodEntry, ...patch }]),
    });
    const report = run(root);
    expect(report.status).toBe("blocked");
    expect(report.allowedDataFiles).toBeUndefined();
    expect(report.allowlistNotes?.length).toBeGreaterThan(0);
  });

  it("ignores a broken allowlist file and still scans everything", async () => {
    const root = await project({ "assets/cities.json": cities, "resux.halal-allow.json": "{not json" });
    const report = run(root);
    expect(report.status).toBe("blocked");
    expect(report.allowlistNotes?.[0]?.path).toBe("resux.halal-allow.json");
  });

  it("lists the allowed file in the signed report files", async () => {
    const root = await project({ "assets/cities.json": cities, "resux.halal-allow.json": allow([goodEntry]) });
    const out = path.join(root, ".resux-out");
    const report = generateHalalReport(scanProject(root), { projectType: "website" }, out);
    expect(report.allowedDataFiles?.[0]?.path).toBe("assets/cities.json");
    const md = await import("node:fs").then((fs) => fs.readFileSync(path.join(out, "halal-report.md"), "utf8"));
    expect(md).toContain("Data Files Allowed By The Project Owner");
    expect(md).toContain(sha(cities));
  });
});
