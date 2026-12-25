import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

// A build with assets/css/tailwind.css runs the app's own tailwindcss CLI. That install was found by asking the app for
// "tailwindcss/package.json" with nothing behind it, so a tailwindcss whose "exports" does not expose that file failed the
// build - while every other reader of an install finds it through its entry. This is the assumption #1083 removed from
// the framework's own install check, and it was still here.
//
// The fixture is a stub CLI rather than the real one: the question is whether the build finds and runs it, and a real
// tailwindcss would make this test about tailwind's output instead.

const repoRoot = path.resolve(import.meta.dirname, "..");
const cliBin = path.join(repoRoot, "dist", "bin.js");
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function appWithHiddenTailwindManifest(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-tailwind-hidden-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "tailwind-app", private: true, type: "module" }), "utf8");
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main><h1>hi</h1></main></template>\n", "utf8");
  await mkdir(path.join(root, "assets", "css"), { recursive: true });
  await writeFile(path.join(root, "assets", "css", "tailwind.css"), "@tailwind utilities;\n", "utf8");
  await writeFile(path.join(root, "resux.config.ts"), 'export default defineResuxConfig({ deploy: { target: "node" } });\n', "utf8");
  // The framework resolves to this checkout, so the build runs as it does for any app.
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(repoRoot, path.join(root, "node_modules", "resuxjs"), "dir");

  // tailwindcss with an exports map that exposes a subpath and nothing else: "tailwindcss/package.json" does not resolve,
  // and "tailwindcss" does. Its bin writes the output file, so a build that found it produces the CSS.
  const tailwind = path.join(root, "node_modules", "tailwindcss");
  await mkdir(path.join(tailwind, "lib"), { recursive: true });
  await writeFile(
    path.join(tailwind, "package.json"),
    JSON.stringify({ name: "tailwindcss", version: "9.9.9", type: "module", exports: { "./lib/*": "./lib/*" }, bin: { tailwindcss: "./cli.mjs" } }, null, 2),
    "utf8",
  );
  await writeFile(path.join(tailwind, "lib", "index.js"), "export default 1;\n", "utf8");
  await writeFile(
    path.join(tailwind, "cli.mjs"),
    'import { writeFileSync } from "node:fs";\n'
      + 'const output = process.argv[process.argv.indexOf("-o") + 1];\n'
      + 'writeFileSync(output, "/* built by the stub tailwind cli */\\n");\n',
    "utf8",
  );
  return root;
}

it("runs the app's tailwindcss CLI when its exports does not expose ./package.json", async () => {
  const root = await appWithHiddenTailwindManifest();
  const result = spawnSync(process.execPath, [cliBin, "build"], {
    cwd: root,
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: "0123456789abcdef0123456789abcdef" },
  });
  const output = `${result.stdout}\n${result.stderr}`;
  // The tailwind step runs before the nitro build, and the fixture carries no nitro, so the build stops after it. What is
  // asserted is the step this change is about: it found the CLI, ran it, and produced the file. The old code failed here,
  // before any of that, with "could not resolve the tailwindcss CLI".
  expect(output, "the build could not resolve a tailwindcss whose exports hides ./package.json").not.toMatch(
    /could not resolve the tailwindcss CLI/,
  );
  // Separator-agnostic: the CLI prints path.relative, which is backslashes on Windows.
  expect(output).toMatch(/Tailwind build .*assets[\\/]css[\\/]tailwind\.css -> public[\\/]tailwind\.css/);
  expect(await readFile(path.join(root, "public", "tailwind.css"), "utf8")).toContain("stub tailwind cli");
}, 240_000);
