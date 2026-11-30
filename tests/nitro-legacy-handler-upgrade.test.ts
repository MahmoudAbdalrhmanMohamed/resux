import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { upgradeLegacyNitroHandler } from "../src/nitro-handler-upgrade.ts";

const CURRENT_HANDLER = "export default 1; // localFetch\n";

// The handler that Resux generated before the in-process fetch change.
const LEGACY_HANDLER = `import { fromNodeMiddleware } from "h3";
import { createResuxNodeHandler } from "resuxjs/node";
import { useNitroApp } from "nitropack/runtime";

let resuxHandler: any;
function getResuxHandler() {
  if (!resuxHandler) {
    let hooks: any;
    try {
      const nitroApp = useNitroApp();
      hooks = nitroApp?.hooks;
    } catch {}
    resuxHandler = createResuxNodeHandler({ hooks });
  }
  return resuxHandler;
}

export default fromNodeMiddleware((req, res, next) => {
  const handler = getResuxHandler();
  handler(req, res);

  if (res.writableEnded) {
    return;
  }

  const done = () => {
    res.off("finish", done);
    res.off("close", done);
    next();
  };

  res.once("finish", done);
  res.once("close", done);
});
`;

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function handlerFile(contents: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-legacy-handler-"));
  roots.push(root);
  await mkdir(path.join(root, ".resux-nitro"), { recursive: true });
  const file = path.join(root, ".resux-nitro", "handler.ts");
  await writeFile(file, contents, "utf8");
  return file;
}

describe("upgrading a generated Nitro handler", () => {
  it("replaces the unedited handler from an older Resux version", async () => {
    const file = await handlerFile(LEGACY_HANDLER);
    expect(await upgradeLegacyNitroHandler(file, CURRENT_HANDLER)).toBe(true);
    expect(await readFile(file, "utf8")).toContain("localFetch");
  });

  it("also replaces it when the file has Windows line endings", async () => {
    const file = await handlerFile(LEGACY_HANDLER.replace(/\n/g, "\r\n"));
    expect(await upgradeLegacyNitroHandler(file, CURRENT_HANDLER)).toBe(true);
    expect(await readFile(file, "utf8")).toContain("localFetch");
  });

  it("never touches a handler the user edited", async () => {
    const edited = `${LEGACY_HANDLER}// my change\n`;
    const file = await handlerFile(edited);
    expect(await upgradeLegacyNitroHandler(file, CURRENT_HANDLER)).toBe(false);
    expect(await readFile(file, "utf8")).toBe(edited);
  });

  it("leaves the current handler alone", async () => {
    const file = await handlerFile(LEGACY_HANDLER);
    await upgradeLegacyNitroHandler(file, CURRENT_HANDLER);
    const current = await readFile(file, "utf8");
    expect(await upgradeLegacyNitroHandler(file, CURRENT_HANDLER)).toBe(false);
    expect(await readFile(file, "utf8")).toBe(current);
  });
});
