import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

// The handler-helper diagnostic warns when a handler calls an h3 helper Resux does not define at handler scope. Its
// candidates come from the h3 the app's handlers will see at request time, so it has to read the app root. It read
// process.cwd() instead, which is whatever directory the build was started from: a build run from a monorepo root, from
// a parent project, or from anywhere that carries its own h3 read that install's exports and stayed silent about the
// names the app's own h3 provides.
//
// This test makes the two directories disagree on purpose. The app root carries an h3 whose exports are `getHeader`
// and `sendRedirect`; the working directory carries one whose only export is `fakeFromCwd`. A warning about `getHeader`
// can only come from the app root.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function writeFakeH3(parent: string, exportedNames: string[]): Promise<void> {
  const packageRoot = path.join(parent, "node_modules", "h3");
  await mkdir(packageRoot, { recursive: true });
  await writeFile(
    path.join(packageRoot, "package.json"),
    JSON.stringify({ name: "h3", version: "1.15.11", main: "index.js" }),
  );
  await writeFile(
    path.join(packageRoot, "index.js"),
    `module.exports = { ${exportedNames.map((name) => `${name}: function ${name}() {}`).join(", ")} };\n`,
  );
}

async function appRootWithHandler(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-helper-root-app-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "server", "api"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>");
  await writeFile(
    path.join(root, "server", "api", "thing.get.ts"),
    "export default defineEventHandler((event) => ({ header: getHeader(event, 'x-thing') }));\n",
  );
  await writeFakeH3(root, ["getHeader", "sendRedirect"]);
  return root;
}

async function otherWorkingDirectory(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-helper-root-cwd-"));
  roots.push(root);
  await writeFakeH3(root, ["fakeFromCwd"]);
  return root;
}

describe("handler helper diagnostics read the app root", () => {
  it("warns about the app's h3 exports when the build starts somewhere else", async () => {
    const appRoot = await appRootWithHandler();
    const elsewhere = await otherWorkingDirectory();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const startedIn = process.cwd();
    const warnings: string[] = [];

    try {
      process.chdir(elsewhere);
      await buildProject(appRoot);
      // Read the calls before mockRestore: restoring a spy clears what it recorded.
      warnings.push(...warn.mock.calls.map((call) => String(call[0] ?? "")));
    } finally {
      process.chdir(startedIn);
      warn.mockRestore();
    }

    expect(warnings.join("\n")).toContain('"getHeader"');
    expect(warnings.join("\n")).not.toContain("fakeFromCwd");
  }, 120000);
});
