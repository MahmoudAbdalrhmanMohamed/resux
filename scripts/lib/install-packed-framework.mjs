import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { chmod, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * tar by absolute path, never by name. A bare "tar" is resolved through PATH, which a caller can write to, and Sonar
 * rates that as a vulnerability on new code (javascript:S4036) - it flagged exactly this call in the site-types check.
 * The fixed locations cover the runners and the usual Linux and macOS layouts, and a machine with none of them says so
 * instead of picking up whatever PATH happens to offer.
 */
export function resolveTar() {
  const candidates = ["/usr/bin/tar", "/bin/tar", "/usr/local/bin/tar", "C:\\Windows\\System32\\tar.exe"];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error(`No tar at any of ${candidates.join(", ")}; installing the packed framework needs one to unpack it.`);
  }
  return found;
}

/**
 * Installs the packed framework into a project whose own dependency tree is already installed, and returns its CLI entry.
 *
 * `npm install <tarball>` is what this replaces, and the reason is measurable rather than theoretical: on 2026-12-17,
 * in a project where `npm ci` had just installed vue-tsc 3.4.2 from a lockfile, running
 * `npm install --no-save --package-lock=false <tarball>` to add the framework moved vue-tsc to 3.4.3 - the version
 * whose publish window (it depended on a @vue/language-core that did not exist yet) reddened every template job that
 * morning. Adding one package through npm re-resolves the whole tree from the ranges in package.json, so a lockfile
 * only pins the tree if npm never gets asked to install anything else. Unpacking the tarball keeps the resolved tree
 * exactly as the lockfile pinned it.
 *
 * The bin entries are written here because npm would have written them: without them `npm run build` cannot find
 * `resux`. They are written for both shells rather than for this platform only, because the same check runs on
 * windows-latest, where `npm run` hands the script to cmd.exe and a shebang script is not executable.
 */
export async function installPackedFramework({ projectRoot, tarballPath }) {
  const modules = path.join(projectRoot, "node_modules");
  const target = path.join(modules, "resuxjs");
  mkdirSync(target, { recursive: true });

  const unpacked = spawnSync(resolveTar(), ["-xzf", tarballPath, "-C", target, "--strip-components=1"], { encoding: "utf8" });
  if (unpacked.status !== 0) {
    throw new Error(`unpacking ${path.basename(tarballPath)} failed\n${unpacked.stdout ?? ""}${unpacked.stderr ?? ""}`);
  }

  const manifest = JSON.parse(await readFile(path.join(target, "package.json"), "utf8"));
  for (const [name, relative] of binEntries(manifest)) {
    await writeBinShim(modules, name, path.join(target, relative));
  }

  const cliEntry = path.join(target, "dist", "bin.js");
  if (!existsSync(cliEntry)) {
    throw new Error("the unpacked framework has no dist/bin.js");
  }
  return cliEntry;
}

/** The package's `bin` as name/target pairs: a string bin is named after the package, an object bin names itself. */
function binEntries(manifest) {
  if (typeof manifest.bin === "string") {
    return [[manifest.name.split("/").pop(), manifest.bin]];
  }
  return Object.entries(manifest.bin ?? {});
}

async function writeBinShim(modules, name, target) {
  const binDir = path.join(modules, ".bin");
  mkdirSync(binDir, { recursive: true });
  const relative = path.relative(binDir, target);
  const unixRelative = relative.split(path.sep).join("/");
  const windowsRelative = relative.split("/").join("\\");

  const shim = path.join(binDir, name);
  await writeFile(shim, `#!/bin/sh\nexec node "$(dirname "$0")/${unixRelative}" "$@"\n`, "utf8");
  await chmod(shim, 0o755);
  await writeFile(path.join(binDir, `${name}.cmd`), `@ECHO off\r\nnode "%~dp0${windowsRelative}" %*\r\n`, "utf8");
}
