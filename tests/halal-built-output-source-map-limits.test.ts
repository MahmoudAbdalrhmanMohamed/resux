import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  scanBuiltOutputParts,
  withBuiltOutputReviewPolicy,
  type IdentifierWalkLimits,
} from "../src/halal-core/scanner/scanBuiltOutput.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

// A bundle carries a name a dependency wrote, and the project's own sources do not. The map beside the bundle is the
// only record that somebody wrote it: the tree walk never reads node_modules. So a map the pass cannot use must not
// hand the decision to the tree leg alone - that blanks every name the project's sources lack, which is every
// dependency's, and a term inside one of them never reaches the rules. These cases hold both caps to that: the name
// stays in the scanned text, and the report names the cap it could not read past.
//
// The name carries a gambling term inside a longer run of letters ("casinoOdds"), which the word-boundary rule reads as
// a name rather than as content: since that rule landed, what these cases pin is the record, not a stop.

const DEPENDENT_NAME = "casinoOdds";
const BUNDLE = `var ${DEPENDENT_NAME}=1;export{${DEPENDENT_NAME}};\n`;
const MAP_PATH = ".output/server/index.mjs.map";
const BUNDLE_PATH = ".output/server/index.mjs";
const DEPENDENCY_INPUT = "../../node_modules/dep/index.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A built project whose bundle depends on a name only `node_modules/dep/index.js` contains. */
async function builtProject(sources: string[] | null): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-map-limits-"));
  roots.push(root);
  await mkdir(path.join(root, ".output", "server"), { recursive: true });
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "node_modules", "dep"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><p>Home</p></template>\n", "utf8");
  await writeFile(path.join(root, "node_modules", "dep", "index.js"), `export const ${DEPENDENT_NAME} = 1;\n`, "utf8");
  await writeFile(path.join(root, "node_modules", "dep", "other.js"), "var x=1;\n", "utf8");
  await writeFile(path.join(root, BUNDLE_PATH), BUNDLE, "utf8");
  if (sources) {
    await writeFile(path.join(root, MAP_PATH), JSON.stringify({ version: 3, sources }), "utf8");
  }
  return root;
}

/** The built-output scan once, and the report the build guard would make of it. */
function scanAndReport(root: string, limits?: IdentifierWalkLimits) {
  const scan = scanBuiltOutputParts(root, undefined, limits);
  const report = evaluateRules(
    {
      routes: [], pages: [], components: [], apiRoutes: [], metadata: {}, envNames: [], dependencies: {}, i18nWords: [],
      contentTexts: scan.appTexts,
      scanSkips: scan.scanSkips,
      endpoints: [], allowedData: { applied: [], rejected: [] },
    } as never,
    withBuiltOutputReviewPolicy({}),
  );
  const bundleText = scan.appTexts.filter(({ file }) => file === BUNDLE_PATH).map(({ text }) => text).join("\n");
  return { scan, report, bundleText };
}

describe("a source map the built-output pass cannot use", () => {
  it("keeps a dependency-written name in the scan while the map is inside its caps", async () => {
    const root = await builtProject([DEPENDENCY_INPUT]);
    const { scan, report, bundleText } = scanAndReport(root);

    expect(bundleText).toContain(DEPENDENT_NAME);
    expect(scan.scanSkips.some((skip) => String(skip.reason).startsWith("source map not used"))).toBe(false);
    expect(report.status).toBe("allowed");
  });

  it("names the input cap and still scans the name it would have blanked", async () => {
    const root = await builtProject([
      ...Array.from({ length: 400 }, () => "../../node_modules/dep/other.js"),
      DEPENDENCY_INPUT,
    ]);
    const { report, bundleText } = scanAndReport(root);

    expect(bundleText).toContain(DEPENDENT_NAME);
    expect(report.status).toBe("allowed");
    expect(report.scanSkips).toContainEqual({
      path: BUNDLE_PATH,
      reason: "source map not used: the map names 401 inputs, over the 400-input cap",
    });
  });

  it("names the character cap and still scans the name it would have blanked", async () => {
    // One input past 32 MiB of text, which is what the pass refuses to read through.
    const root = await builtProject([DEPENDENCY_INPUT, "../../node_modules/dep/big.js"]);
    await writeFile(path.join(root, "node_modules", "dep", "big.js"), "a".repeat(33 * 1024 * 1024), "utf8");
    const { report, bundleText } = scanAndReport(root);

    expect(bundleText).toContain(DEPENDENT_NAME);
    expect(report.status).toBe("allowed");
    expect(report.scanSkips).toContainEqual({
      path: BUNDLE_PATH,
      reason: "source map not used: the map's inputs carry more than 33554432 characters",
    });
  });

  it("still lets the project's own sources decide when there is no map at all", async () => {
    // The documented narrowing, unchanged: with no map, a name only a dependency wrote is blanked. It is pinned here so
    // that the discarded-map case above cannot drift into it and so nobody widens this case by accident.
    const root = await builtProject(null);
    const { report, bundleText } = scanAndReport(root);

    expect(bundleText).not.toContain(DEPENDENT_NAME);
    expect(report.status).toBe("allowed");
  });

  it("names an identifier walk that stopped at its file cap in the report", async () => {
    const root = await builtProject([DEPENDENCY_INPUT]);
    await writeFile(path.join(root, "pages", "about.vue"), "<template><p>About</p></template>\n", "utf8");

    const capped = scanAndReport(root, { files: 1, characters: 256 * 1024 * 1024 });
    expect(capped.scan.identifierWalk.stoppedBy).toBe("1-file cap");
    expect(capped.report.scanSkips).toContainEqual({
      path: ".",
      reason: "identifier record not used: stopped at the 1-file cap",
    });

    // The same project under the default caps records nothing, so the row means the cap and not the walk.
    expect(scanAndReport(root).report.scanSkips.some((skip) => String(skip.reason).startsWith("identifier record not used"))).toBe(false);
  });
});
