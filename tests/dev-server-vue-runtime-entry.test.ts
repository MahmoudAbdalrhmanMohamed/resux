import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalDevPath, createDevResolveAlias, devServerPaths, startViteDevServer } from "../src/cli.js";

const requireFromHere = createRequire(import.meta.url);

// `resux dev` compiles the client with a vite dev server instead of the production bundler, so its `vue` alias has to
// pick the same entry the production client build and the island build pick. `require.resolve("vue")` answers with the
// CommonJS build that carries the template compiler: the dev client would ship the compiler, and a component that
// renders from a runtime `template` string would work in dev and fail in the production client, which aliases the
// runtime-only ESM entry.

describe("dev server vue alias", () => {
  it("resolves vue to the runtime-only ESM entry the production build uses", () => {
    const alias = createDevResolveAlias("/tmp/resux-dev-app", "/tmp/resux-dev-app/.resux");

    expect(alias.vue).toBe(requireFromHere.resolve("vue/dist/vue.runtime.esm-bundler.js"));
    expect(alias.vue).not.toBe(requireFromHere.resolve("vue"));
  });

  it("keeps the client runtime and app aliases the dev server needs", () => {
    const alias = createDevResolveAlias("/tmp/resux-dev-app", "/tmp/resux-dev-app/.resux");

    // The alias value is a filesystem path, so it is built with the platform's separator: comparing it against a
    // literal with forward slashes passed on Linux and failed on windows-latest, where path.join writes backslashes.
    expect(alias["/__resux/runtime-client.mjs"]).toBe(path.join("/tmp/resux-dev-app/.resux", "vite-client", "runtime-client.mjs"));
    expect(alias["@"]).toBe("/tmp/resux-dev-app");
    expect(alias["~"]).toBe("/tmp/resux-dev-app");
  });
});

// One directory, two names. Windows hands out an 8.3 short name and a long one, and `os.tmpdir()` answers with the
// short one, so a project rooted there reached the dev aliases in a spelling Vite does not use: Vite canonicalises every
// id it resolves with the native realpath, while the alias value is used verbatim. Measured on windows-latest, one file
// came back as two URLs - `/@fs/C:/Users/RUNNER~1/.../shared/singleton.ts` and
// `/@fs/C:/Users/runneradmin/.../shared/singleton.ts` - and a document's module map evaluates each URL separately, so a
// module with module-level state was evaluated twice.
//
// A symlink is the same shape on a platform without short names: two names for one directory, one of them canonical.
// The alias has to name the canonical one, or "~" and a relative import disagree about the URL of the same file.
describe("the dev server's aliases name the root as the platform does", () => {
  it("uses the canonical spelling of a root reached through another name", async () => {
    const real = await mkdtemp(path.join(os.tmpdir(), "resux-dev-alias-real-"));
    const link = `${real}-link`;
    await symlink(real, link, "dir");
    // The runtime-client alias names a file inside the build directory, so that directory exists by the time the dev
    // server builds its aliases; the test creates it for the same reason.
    await mkdir(path.join(real, ".resux", "vite-client"), { recursive: true });
    try {
      // Compared as paths, not as spellings: the same directory is `C:\Users\x` from one side and `C:/Users/x` from
      // another, and a test that compares strings fails on the platform the whole change exists for. `path.normalize`
      // is the platform's own rule, so the short-name case this test is about is still caught - only separators fold.
      const canonical = await realpath(real);
      const samePath = (actual: string, expected: string): void => {
        expect(path.normalize(actual)).toBe(path.normalize(expected));
      };
      const alias = createDevResolveAlias(link, path.join(link, ".resux"));
      samePath(alias["~"]!, canonical);
      samePath(alias["@"]!, canonical);
      samePath(alias["/__resux/runtime-client.mjs"]!, path.join(canonical, ".resux", "vite-client", "runtime-client.mjs"));
      // The step itself, named: a spelling that is not the platform's comes back canonical, and a path that does not
      // exist keeps what it was given rather than throwing.
      samePath(canonicalDevPath(link), canonical);
      expect(canonicalDevPath(path.join(link, "no-such-file.ts"))).toBe(path.join(link, "no-such-file.ts"));
      // The server's own half: the Vite root and the app root both come from this, so a short spelling cannot survive
      // in one of them and not the other. Asserted on the function the server calls, because the server itself is not
      // reachable from a test and a dev server on a symlinked root already canonicalises on Linux - which is why the
      // Windows run of the island module-identity case is the end-to-end proof and this is the unit that backs it.
      const paths = devServerPaths(path.join(link, ".resux"));
      samePath(paths.outDir, path.join(canonical, ".resux"));
      samePath(paths.appRoot, canonical);
      samePath(paths.viteRoot, path.join(canonical, ".resux", "vite-client"));
    } finally {
      await rm(link, { force: true });
      await rm(real, { recursive: true, force: true });
    }
  });
});

// The server's own half, asserted on the config it hands Vite rather than on the server Vite gives back: Vite
// canonicalises the root it reports, so a server-side assertion passes whether or not the derivation was canonical and
// proves nothing. The config the dev server builds is the artefact the disagreement was in, so that is what is read -
// through the hook the server calls with it.
it("builds its Vite root from the canonical spelling of the output directory", async () => {
  const real = await mkdtemp(path.join(os.tmpdir(), "resux-dev-root-real-"));
  const link = `${real}-link`;
  await symlink(real, link, "dir");
  await mkdir(path.join(real, ".resux", "vite-client"), { recursive: true });
  let handed: Record<string, any> | undefined;
  const buildOptions = {
    hooks: {
      callHook: async (name: string, payload: Record<string, any>) => {
        if (name === "vite:extendConfig") handed = payload.config;
      },
    },
  } as unknown as Parameters<typeof startViteDevServer>[1];
  const vite = await startViteDevServer(
    path.join(link, ".resux"),
    buildOptions,
    { host: "127.0.0.1", https: false } as Parameters<typeof startViteDevServer>[2],
  );
  try {
    const canonical = await realpath(real);
    expect(handed, "the dev server should hand Vite a config through the vite:extendConfig hook").toBeDefined();
    expect(path.normalize(String(handed!.root))).toBe(path.normalize(path.join(canonical, ".resux", "vite-client")));
    // Both halves in one place: the alias the server passes alongside the root names the same spelling, so "~" and the
    // ids Vite resolves itself cannot disagree about one file's URL.
    expect(path.normalize(handed!.resolve.alias["~"])).toBe(path.normalize(canonical));
  } finally {
    await vite.close();
    await rm(link, { force: true });
    await rm(real, { recursive: true, force: true });
  }
}, 60_000);
