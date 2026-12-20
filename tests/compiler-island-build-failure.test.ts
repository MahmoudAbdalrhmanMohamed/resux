import path from "node:path";
import { describe, expect, it } from "vitest";
import { isIslandServerBuildFailure } from "../src/compiler/index.ts";

// The build retries without islands only when it can blame the failure on one. Get this wrong in the permissive
// direction and a real failure is swallowed, the app ships with every island client-only, and the only trace is a
// warning; get it wrong in the strict direction and an island-only problem stops the whole build. Nothing tested it,
// so these pin both sides: the error shapes it must recognise, and the ones it must not claim.

const outDir = path.join(process.cwd(), "app", ".resux");
const islandFile = path.join(process.cwd(), "app", "islands", "Counter.vue");
const islands = [
  { name: "Counter", file: islandFile },
] as unknown as Parameters<typeof isIslandServerBuildFailure>[1];

describe("isIslandServerBuildFailure", () => {
  it("recognises an error whose id is an island source file", () => {
    expect(isIslandServerBuildFailure({ id: islandFile, message: "boom" }, islands, outDir)).toBe(true);
  });

  it("recognises the same path written relative to the working directory", () => {
    const relative = path.relative(process.cwd(), islandFile);
    expect(isIslandServerBuildFailure({ id: relative, message: "boom" }, islands, outDir)).toBe(true);
  });

  it("recognises an error located in the generated island server directory", () => {
    const generated = path.join(outDir, "server", "vue-islands", "Counter.mjs");
    expect(isIslandServerBuildFailure({ id: generated, message: "boom" }, islands, outDir)).toBe(true);
  });

  it("recognises an error whose location is the island file", () => {
    expect(isIslandServerBuildFailure({ loc: { file: islandFile }, message: "boom" }, islands, outDir)).toBe(true);
  });

  it("recognises an error that only names the island file in its message", () => {
    expect(
      isIslandServerBuildFailure(new Error(`Could not resolve "${islandFile}"`), islands, outDir),
    ).toBe(true);
  });

  it("does not claim a failure about a page, the app shell or an unrelated module", () => {
    for (const id of [
      path.join(process.cwd(), "app", "pages", "index.vue"),
      path.join(process.cwd(), "app", "app.vue"),
      path.join(process.cwd(), "app", "components", "Button.vue"),
    ]) {
      expect(isIslandServerBuildFailure({ id, message: "boom" }, islands, outDir), id).toBe(false);
    }
  });

  it("does not claim a failure that only mentions islands in prose", () => {
    expect(
      isIslandServerBuildFailure(new Error("an island could not be compiled"), islands, outDir),
    ).toBe(false);
  });

  it("does not claim a failure with nothing to match on", () => {
    expect(isIslandServerBuildFailure(null, islands, outDir)).toBe(false);
    expect(isIslandServerBuildFailure(undefined, islands, outDir)).toBe(false);
    expect(isIslandServerBuildFailure({}, islands, outDir)).toBe(false);
    expect(isIslandServerBuildFailure("island", islands, outDir)).toBe(false);
    expect(isIslandServerBuildFailure({ id: 42 }, islands, outDir)).toBe(false);
  });

  it("claims nothing when the app has no islands", () => {
    expect(isIslandServerBuildFailure({ id: islandFile, message: "boom" }, [], outDir)).toBe(false);
  });
});
