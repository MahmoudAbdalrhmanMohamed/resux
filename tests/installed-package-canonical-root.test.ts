import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { describeInstalledPath, resolveInstalledPackage } from "../src/installed-package.ts";

// Every root this resolver returns is canonical: the realpath of the install, in the one form a caller can compare to a
// realpath. Windows answers the same directory two ways - the 8.3 short form a temp path arrives in (C:\...\RUNNER~1\...)
// and the long form - and the compiler and the deploy both compare a resolved root against a realpath, so a root in the
// other form is a comparison that fails for a directory that is right there.
//
// The install that parses is covered in tests/framework-install-shape.test.ts; this is the other answer it returns, the
// one a report is built from, so that a caller cannot get one form from a readable install and another from a broken one.
// The fixture reaches the app through a link and installs a package only the directory walk can find, so the walk builds
// a path out of the link and the assertion is that the answer comes back as the realpath - which fails on any platform,
// not only where short names exist.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

it("reports an unreadable install's directory as its realpath too", async () => {
  const realApp = await mkdtemp(path.join(os.tmpdir(), "resux-unreadable-root-"));
  const linkParent = await mkdtemp(path.join(os.tmpdir(), "resux-unreadable-link-"));
  roots.push(realApp, linkParent);
  const appLink = path.join(linkParent, "app");
  await symlink(realApp, appLink, "dir");
  await writeFile(path.join(realApp, "package.json"), JSON.stringify({ name: "app", private: true }), "utf8");
  const packageRoot = path.join(realApp, "node_modules", "broken");
  await mkdir(packageRoot, { recursive: true });
  // A manifest that will not parse, and an exports map with no "." entry, so only the directory walk finds it.
  // A manifest that will not parse, and no "." entry in its exports: Node refuses the manifest and names it, which is the
  // answer this is about, and nothing but the directory walk could have found the package either way.
  await writeFile(
    path.join(packageRoot, "package.json"),
    '{ "name": "broken", "version": "1.0.0", "exports": { "./only": "./index.js" }, }\n',
    "utf8",
  );
  await writeFile(path.join(packageRoot, "index.js"), "export default 1;\n");

  const installed = resolveInstalledPackage(appLink, "broken");

  expect(installed.status).toBe("unreadable");
  expect(
    installed.status === "unreadable" ? installed.root : null,
    "the unreadable root is not the realpath, so a caller comparing it to one gets a different string",
  ).toBe(await realpath(packageRoot));
  expect(installed.status === "unreadable" ? installed.root : null).not.toBe(path.join(appLink, "node_modules", "broken"));
});

it("names a file inside the app root relatively, whichever form the app root arrived in", async () => {
  // The reviewer's note, and the CI red that made it: the app root arrives in the 8.3 short form a Windows temp path
  // carries while the target is already canonical, relative() between the two escapes with ".." for a file that sits
  // inside the app root, and the message prints an absolute path where a relative one was meant. The fixture makes the
  // two forms differ on any platform by reaching the app through a link.
  const realApp = await mkdtemp(path.join(os.tmpdir(), "resux-describe-root-"));
  const linkParent = await mkdtemp(path.join(os.tmpdir(), "resux-describe-link-"));
  roots.push(realApp, linkParent);
  const appLink = path.join(linkParent, "app");
  await symlink(realApp, appLink, "dir");
  const target = path.join(realApp, "node_modules", "resuxjs", "dist", "not-shipped", "index.js");

  expect(
    describeInstalledPath(appLink, target),
    "a file inside the app root was named absolutely because the two sides were not canonicalised",
  ).toBe("node_modules/resuxjs/dist/not-shipped/index.js");
});

it("names a file that does not exist yet in the same space as one that does", async () => {
  // The compiler's warning is built from the paths it looked for, which by definition are usually not there. A missing
  // path that keeps its raw form is compared against a canonical app root, so the same file is named relatively when it
  // exists and absolutely when it does not - which is what the reviewer measured against the built dist. The link in the
  // app root makes the two spaces differ on any platform.
  const realApp = await mkdtemp(path.join(os.tmpdir(), "resux-missing-root-"));
  const linkParent = await mkdtemp(path.join(os.tmpdir(), "resux-missing-link-"));
  roots.push(realApp, linkParent);
  const appLink = path.join(linkParent, "app");
  await symlink(realApp, appLink, "dir");
  await mkdir(path.join(realApp, "dist"), { recursive: true });
  await writeFile(path.join(realApp, "dist", "exists.mjs"), "export {};\n", "utf8");

  // The three rows the reviewer measured: the file that exists, the same file missing, and the same file missing with a
  // canonical app root. All three name the same file, so all three have to come back as the same string.
  expect(describeInstalledPath(appLink, path.join(appLink, "dist", "exists.mjs"))).toBe("dist/exists.mjs");
  expect(
    describeInstalledPath(appLink, path.join(appLink, "dist", "missing.mjs")),
    "a missing file was named absolutely while the same file existing would be named relatively",
  ).toBe("dist/missing.mjs");
  expect(describeInstalledPath(await realpath(realApp), path.join(realApp, "dist", "missing.mjs"))).toBe("dist/missing.mjs");
});
