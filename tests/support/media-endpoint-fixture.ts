import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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
  /** The fixture app's directory, so a test can look at what the server wrote inside it. */
  root: string;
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
  options: {
    page?: string;
    beforeBuild?: (root: string) => Promise<void>;
    /**
     * The app's `siteUrl`. "auto" reserves a port first and points the app at its own loopback origin, which is what a
     * fixture needs: the origin has to be known before the build and be the one the server ends up listening on.
     */
    siteUrl?: string;
  } = {},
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
    // A fixture app knows its own origin, which is what the media path needs: without it the server derives the origin
    // from the request and refuses a loopback source. Pass `siteUrl: "none"` for the cases that test that path.
    let reservedPort = 0;
    const siteUrlOption = options.siteUrl ?? "auto";
    if (siteUrlOption !== "none") {
      const probe = createServer();
      await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
      reservedPort = (probe.address() as AddressInfo).port;
      await new Promise<void>((resolve) => probe.close(() => resolve()));
    }
    if (siteUrlOption !== "none") {
      const siteUrl = siteUrlOption === "auto" ? `http://127.0.0.1:${reservedPort}` : siteUrlOption;
      const existing = typeof files["resux.config.ts"] === "string" ? files["resux.config.ts"] : undefined;
      const source = existing
        ? existing.replace(/export default (defineResuxConfig\(\s*)?\{/, (match: string, wrapper?: string) =>
            `export default ${wrapper ?? ""}{\n  siteUrl: ${JSON.stringify(siteUrl)},`)
        : `export default defineResuxConfig({ siteUrl: ${JSON.stringify(siteUrl)} });\n`;
      await writeFile(path.join(root, "resux.config.ts"), source);
    }
    if (options.beforeBuild) {
      await options.beforeBuild(root);
    }
    await buildProject(root);
    await linkFrameworkPackage(root);
    const server = createServer(createResuxNodeHandler({ appRoot: root }));
    await new Promise<void>((resolve) => server.listen(reservedPort || 0, "127.0.0.1", resolve));
    cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("No port");
    }
    return {
      base: `http://127.0.0.1:${address.port}`,
      root,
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
