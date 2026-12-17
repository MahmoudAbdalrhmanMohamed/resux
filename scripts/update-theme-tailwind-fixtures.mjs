// Regenerates tests/fixtures/theme-tailwind, the compiled CSS the theme check loads into Chromium.
//
// This is the only place in the repository that installs Tailwind. The check itself used to, inside the browser job -
// and Browser resumability is one of the four required checks, so a Tailwind publish window was enough to redden a
// required check for a reason unrelated to the change. Run this by hand when you mean to move the fixture:
//
//   npm run update:theme-tailwind-fixtures
//
// It compiles the same three variants the check asserts on, writes each file with a header naming the version it was
// built with, and prints what it wrote. The check refuses to run when a fixture's header disagrees with
// TAILWIND_VERSIONS in scripts/lib/theme-tailwind-fixtures.mjs, so the two move together or not at all.

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  THEME_TAILWIND_FIXTURES,
  TAILWIND_VERSIONS,
  fixtureHeader,
  themeTailwindFixturePath,
} from "./lib/theme-tailwind-fixtures.mjs";

const repoRoot = process.cwd();
const html = '<div id="tw" class="bg-white dark:bg-black">tw</div>';
const work = await mkdtemp(path.join(os.tmpdir(), "resux-theme-tailwind-"));

function run(command, args, cwd) {
  const needsShell = process.platform === "win32" && !command.toLowerCase().endsWith(".exe");
  const result = spawnSync(command, args, { cwd, encoding: "utf8", shell: needsShell });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed:\n${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

try {
  for (const fixture of THEME_TAILWIND_FIXTURES) {
    const dir = path.join(work, fixture.file.replace(/\.css$/, ""));
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "in.html"), html, "utf8");
    await writeFile(path.join(dir, "package.json"), '{"name":"tw-fixture","private":true}\n', "utf8");

    if (fixture.variant.family === "v3") {
      run("npm", ["install", "--no-audit", "--no-fund", `tailwindcss@${TAILWIND_VERSIONS.v3}`], dir);
      await writeFile(path.join(dir, "tailwind.config.cjs"), 'module.exports = { darkMode: "selector", content: ["./in.html"] };\n', "utf8");
      await writeFile(path.join(dir, "in.css"), "@tailwind utilities;\n", "utf8");
      run("npx", ["tailwindcss", "-i", "in.css", "-o", "out.css"], dir);
    } else {
      run(
        "npm",
        ["install", "--no-audit", "--no-fund", `tailwindcss@${TAILWIND_VERSIONS.v4}`, `@tailwindcss/cli@${TAILWIND_VERSIONS.v4}`],
        dir,
      );
      const selector = fixture.variant.selector;
      await writeFile(path.join(dir, "in.css"), `@import "tailwindcss";\n@custom-variant dark (&:where(${selector}, ${selector} *));\n`, "utf8");
      run("npx", ["@tailwindcss/cli", "-i", "in.css", "-o", "out.css"], dir);
    }

    const compiled = await readFile(path.join(dir, "out.css"), "utf8");
    if (!/dark\\:bg-black/.test(compiled)) {
      throw new Error(`${fixture.name}: the compiled CSS has no dark: utility, so the fixture would prove nothing`);
    }

    const target = themeTailwindFixturePath(repoRoot, fixture);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `${fixtureHeader(fixture)}\n${compiled}`, "utf8");
    console.log(`wrote ${path.relative(repoRoot, target)} (tailwindcss ${fixture.tailwind}, ${compiled.length} bytes)`);
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
