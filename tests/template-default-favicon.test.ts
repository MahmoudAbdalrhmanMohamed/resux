import { describe, expect, it } from "vitest";
import { access, readFile } from "node:fs/promises";
import path from "node:path";

const templateRoot = path.resolve(__dirname, "../templates/default");

// templates/default ships public/favicon.svg, but its head never linked it, so the template app served no
// favicon while the apps `resux init` generates do. Keep the file and the link together.
describe("templates/default: the favicon is linked, not just shipped", () => {
  it("links /favicon.svg from the template's head", async () => {
    const config = await readFile(path.join(templateRoot, "resux.config.ts"), "utf8");
    expect(config).toMatch(/rel:\s*"icon"/);
    expect(config).toContain("/favicon.svg");
  });

  it("ships the file the link points at", async () => {
    await expect(access(path.join(templateRoot, "public", "favicon.svg"))).resolves.toBeUndefined();
  });
});
