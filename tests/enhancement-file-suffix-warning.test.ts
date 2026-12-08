import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function makeProject(name: string, files: Record<string, string>): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-enhancement-warning-${name}-${Date.now()}`);
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name, private: true, type: "module" }, null, 2), "utf8");
  for (const [relative, contents] of Object.entries(files)) {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents, "utf8");
  }
  return root;
}

const page = `<template><main>page</main></template>`;
const enhancement = `export default defineClientEnhancement('probe', () => () => {});\n`;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("enhancement files without the .client suffix", () => {
  it("warns at build time and names the file and the expected suffix", async () => {
    const root = await makeProject("skip", {
      "pages/index.vue": page,
      "enhancements/probe.ts": enhancement,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await buildProject(root, path.join(root, ".resux"));

    const messages = warn.mock.calls.map((call) => String(call[0])).join("\n");
    expect(messages).toContain("enhancements/probe.ts");
    expect(messages).toContain(".client.ts");
  }, 30000);

  it("stays quiet for a helper a registered enhancement imports, and still warns for an orphan", async () => {
    const root = await makeProject("helper", {
      "pages/index.vue": page,
      "enhancements/helpers.ts": "export const helper = 1;\n",
      "enhancements/orphan.ts": "export const orphan = 1;\n",
    });
    // The specifier is absolute because a relative import from an enhancement file does not resolve in the generated
    // client module today; that gap is separate from this warning and is noted on the pull request.
    const helperSpecifier = path.join(root, "enhancements", "helpers").split(path.sep).join("/");
    await writeFile(
      path.join(root, "enhancements", "probe.client.ts"),
      `import { helper } from ${JSON.stringify(helperSpecifier)};\nexport default defineClientEnhancement("probe", () => () => { void helper; });\n`,
      "utf8",
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await buildProject(root, path.join(root, ".resux"));

    const messages = warn.mock.calls.map((call) => String(call[0])).join("\n");
    expect(messages).not.toContain("enhancements/helpers.ts");
    expect(messages).toContain("enhancements/orphan.ts");
  }, 30000);

  it("stays quiet for a correctly named enhancement", async () => {
    const root = await makeProject("ok", {
      "pages/index.vue": page,
      "enhancements/probe.client.ts": enhancement,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await buildProject(root, path.join(root, ".resux"));

    const messages = warn.mock.calls.map((call) => String(call[0])).join("\n");
    expect(messages).not.toContain("probe.client.ts");
  }, 30000);
});
