#!/usr/bin/env node
// Two clean builds of the same commit must produce the same published package.
//
// This is the guard for the declaration emit. tsdown's dts pipeline reordered the props and the
// emits union of dist/ui/index.d.ts and dist/ui/verification-code.d.ts between two builds of one
// commit, so two tarballs of one commit differed in content while every other file matched. The
// build now takes its declarations from tsc (see the build script and tsdown.config.ts), and this
// check fails the moment that changes: it builds twice, packs each build, and compares the bytes.
//
// The comparison is on the tarball rather than on dist, because dist legitimately carries
// dist/runtime-build-stamp.json (builtAt and pid, read by scripts/check-runtime-regexes.mjs) and the
// published package excludes it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(root, "dist");

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options });
}

function buildOnce() {
  // tsc -b is incremental: without the tsbuildinfo gone, a wiped dist makes it a no-op and the
  // build fails later on a missing declaration. The build script already forces it.
  rmSync(distDir, { recursive: true, force: true });
  run("npm", ["run", "build"]);
}

function packInto(dir) {
  mkdirSync(dir, { recursive: true });
  const [packed] = JSON.parse(run("npm", ["pack", "--pack-destination", dir, "--json"]));
  return { file: path.join(dir, packed.filename), name: packed.filename };
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

const work = mkdtempSync(path.join(tmpdir(), "resux-reproducible-"));
try {
  buildOnce();
  const first = packInto(path.join(work, "first"));
  buildOnce();
  const second = packInto(path.join(work, "second"));

  const firstSha = sha256(first.file);
  const secondSha = sha256(second.file);
  if (firstSha === secondSha) {
    console.log(`reproducible: two builds of this commit packed to ${first.name} sha256 ${firstSha}`);
    process.exit(0);
  }

  console.error(`not reproducible: two builds of this commit gave different ${first.name}`);
  console.error(`  build 1 sha256 ${firstSha}`);
  console.error(`  build 2 sha256 ${secondSha}`);
  // Name the files that moved, so the failure says what changed rather than only that something did.
  for (const [dir, file] of [["first", first.file], ["second", second.file]]) {
    const target = path.join(work, dir, "package");
    run("tar", ["xzf", file, "-C", path.join(work, dir)]);
    mkdirSync(target, { recursive: true });
  }
  let diff = "";
  try {
    diff = execFileSync("diff", ["-rq", path.join(work, "first", "package"), path.join(work, "second", "package")], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    // diff exits 1 when the trees differ, which is the case this branch is for.
    diff = typeof error.stdout === "string" ? error.stdout : "";
  }
  console.error(diff.split("\n").filter(Boolean).slice(0, 20).join("\n"));
  process.exit(1);
} finally {
  rmSync(work, { recursive: true, force: true });
}
