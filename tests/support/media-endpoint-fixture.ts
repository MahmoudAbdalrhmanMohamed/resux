import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

/**
 * Points the throwaway app at the installed framework package. A fixture built in the OS temp dir has no node_modules of
 * its own, so the server bundle it builds cannot resolve "resuxjs"; the link makes it resolve to whichever copy the suite
 * is testing, the checkout or the published package.
 */
async function linkFrameworkPackage(root: string): Promise<void> {
  let packageDir = process.env.RESUX_PACKAGE;
  if (!packageDir) {
    try {
      packageDir = path.dirname(fileURLToPath(import.meta.resolve("resuxjs/package.json")));
    } catch {
      return;
    }
  }
  const target = path.join(root, "node_modules", "resuxjs");
  await mkdir(path.dirname(target), { recursive: true });
  await rm(target, { recursive: true, force: true });
  await symlink(packageDir, target, "junction");
}

/** A 1x1 transparent PNG, for fixtures that need a real image. */
export const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AH8wS9JAAAAAElFTkSuQmCC",
  "base64",
);

export interface MediaEndpointFixture {
  /** Base URL of a running server for the built fixture app. */
  base: string;
  /** Removes the temp app and closes the server. */
  close: () => Promise<void>;
}

/**
 * Builds a throwaway app with the given files and serves it with the node handler, so a test can make real requests to
 * the media endpoints. `files` maps a path inside the app to its contents.
 */
export async function startMediaEndpointFixture(
  name: string,
  files: Record<string, string | Buffer>,
  options: { page?: string; beforeBuild?: (root: string) => Promise<void> } = {},
): Promise<MediaEndpointFixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), `resux-${name}-`));
  const cleanup: Array<() => Promise<unknown>> = [() => rm(root, { recursive: true, force: true })];
  try {
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ name, type: "module" }),
    );
    await writeFile(
      path.join(root, "pages/index.vue"),
      options.page
        ?? '<template><main><ResuxImg src="/img/source.png" alt="a" fallback-src="/img/fallback.png" loading="lazy" /></main></template>',
    );
    for (const [relative, contents] of Object.entries(files)) {
      const target = path.join(root, relative);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, contents);
    }
    if (options.beforeBuild) {
      await options.beforeBuild(root);
    }
    await buildProject(root);
    await linkFrameworkPackage(root);
    const server = createServer(createResuxNodeHandler({ appRoot: root }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("No port");
    }
    return {
      base: `http://127.0.0.1:${address.port}`,
      close: async () => {
        for (const step of cleanup.reverse()) {
          await step();
        }
      },
    };
  } catch (error) {
    for (const step of cleanup.reverse()) {
      await step();
    }
    throw error;
  }
}
