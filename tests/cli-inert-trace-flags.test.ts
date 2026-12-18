import { spawnSync } from "node:child_process";
import path from "node:path";
import { expect, it } from "vitest";

const bin = path.resolve("dist", "bin.js");

it.each([
  ["--trace-resume", "resux inspect bundles"],
  ["--trace-routes", "resux inspect routes"],
])("refuses the inert %s flag and names a working diagnostic", (flag, alternative) => {
  const run = spawnSync(process.execPath, [bin, "check", flag], { encoding: "utf8", timeout: 20_000 });
  expect(run.error).toBeUndefined();
  expect(run.status).toBe(1);
  expect(run.stderr).toContain(`${flag} never produced trace output`);
  expect(run.stderr).toContain(alternative);
}, 25_000);
