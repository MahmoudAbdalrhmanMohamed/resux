import { mkdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runCreateResux } from "resuxjs/create";

// `seo` used to head the list `--features` advertises, which read as though a scaffold had no SEO until you asked for
// it. The default, full and dashboard templates ship the useSeoMeta block on their starter pages already. It is still
// a feature for the templates that do not ship it: i18n, pwa, media and package-compatibility strip the block unless
// the flag names seo. The minimal template writes a different index page that carries no SEO block at all. These cases hold both halves, so dropping it from the advertised list cannot quietly stop
// it working.

interface StarterPages {
  index: string;
  about: string | null;
}

async function readIfPresent(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function scaffold(name: string, args: string[]): Promise<StarterPages> {
  const tempRoot = path.join(os.tmpdir(), `resux-seo-${name}-${Date.now()}`);
  const cwd = process.cwd();
  await mkdir(tempRoot, { recursive: true });
  try {
    process.chdir(tempRoot);
    await runCreateResux([name, "--yes", "--no-install", ...args]);
    return {
      index: await readFile(path.join(tempRoot, name, "pages", "index.vue"), "utf8"),
      about: await readIfPresent(path.join(tempRoot, name, "pages", "about.vue")),
    };
  } finally {
    process.chdir(cwd);
  }
}

describe("the seo starter feature", () => {
  it("keeps the SEO block when a template that does not ship it is asked for it", async () => {
    const pages = await scaffold("seo-on-pwa", ["--template", "pwa", "--features", "seo"]);

    expect(pages.index).toContain("useSeoMeta({");
    expect(pages.about ?? "").toContain("useSeoMeta({");
  });

  it("strips it when that template is not asked for it", async () => {
    const pages = await scaffold("seo-off-pwa", ["--template", "pwa"]);

    expect(pages.index).not.toContain("useSeoMeta(");
    expect(pages.about ?? "").not.toContain("useSeoMeta(");
  });

  it("keeps it for the default template without the flag, because that template ships it", async () => {
    const pages = await scaffold("seo-default", []);

    expect(pages.index).toContain("useSeoMeta({");
    expect(pages.about ?? "").toContain("useSeoMeta({");
  });
});
