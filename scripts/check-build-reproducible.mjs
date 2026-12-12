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
import { gunzipSync } from "node:zlib";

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

/** A tar header field, which is fixed width and padded with NUL bytes. */
function headerField(header, from, to) {
  const raw = header.subarray(from, to).toString("utf8");
  const end = raw.indexOf("\0");
  return end === -1 ? raw : raw.slice(0, end);
}

/** Orders archive entry names by code unit, the same order for the same names on every run. */
function compareEntryNames(left, right) {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

/** Every file in a .tgz as name -> sha256 of its contents, read out of the archive itself. */
function readArchive(file) {
  const archive = gunzipSync(readFileSync(file));
  const entries = new Map();
  let offset = 0;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    const name = headerField(header, 0, 100);
    if (!name) {
      break;
    }
    const prefix = headerField(header, 345, 500);
    const size = Number.parseInt(headerField(header, 124, 136).trim(), 8) || 0;
    const type = String.fromCodePoint(header[156]);
    const body = archive.subarray(offset + 512, offset + 512 + size);
    if (type === "0" || type === "\0") {
      entries.set(prefix ? `${prefix}/${name}` : name, createHash("sha256").update(body).digest("hex"));
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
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
  // Name the files that moved, so the failure says what changed rather than only that something did. The archive is
  // read here rather than through `tar` and `diff`: spawning a command by name is a PATH lookup, and a check that runs
  // in CI should not depend on which binary a runner's PATH resolves first.
  const firstEntries = readArchive(first.file);
  const secondEntries = readArchive(second.file);
  const names = [...new Set([...firstEntries.keys(), ...secondEntries.keys()])].sort(compareEntryNames);
  const differing = names.filter((name) => firstEntries.get(name) !== secondEntries.get(name));
  for (const name of differing.slice(0, 20)) {
    let note = "";
    if (!firstEntries.has(name)) {
      note = " (only in build 2)";
    } else if (!secondEntries.has(name)) {
      note = " (only in build 1)";
    }
    console.error(`  differs: ${name}${note}`);
  }
  if (differing.length > 20) {
    console.error(`  and ${differing.length - 20} more`);
  }
  process.exit(1);
} finally {
  rmSync(work, { recursive: true, force: true });
}
