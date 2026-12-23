import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

// A top-level key that names a built-in module which cannot claim it - `security:`, `performance:` - was read by
// nothing. The build succeeded, the warning told the reader to "ignore this warning if a module provides it", and the
// project shipped with no CSP and with CSS that was never inlined. A module opts into a top-level key by declaring
// `meta.configKey`, and these two declare none, so no reading of the config can ever apply what they hold. The gate
// below refuses the shape and names the tuple form that works.

const roots: string[] = [];

beforeEach(() => {
  delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
});

afterEach(async () => {
  process.exitCode = 0;
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function createProject(config: string, files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-misplaced-key-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "misplaced-key", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  await writeFile(path.join(root, "resux.config.ts"), config, "utf8");
  for (const [file, body] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), body, "utf8");
  }
  return root;
}

async function failure(root: string): Promise<Error> {
  const caught = await buildProject(root).then(
    () => null,
    (error: unknown) => error,
  );
  expect(caught, "the build was expected to refuse this config").toBeInstanceOf(Error);
  return caught as Error;
}

describe("a config key that names a built-in module which cannot claim it", () => {
  it("fails the build, naming the key and the tuple form", async () => {
    // Both keyless built-ins, so the gate is the module table rather than a hardcoded name.
    for (const key of ["security", "performance"]) {
      const root = await createProject(`export default defineResuxConfig({
  ${key}: { route: "/**" },
});
`);
      const warnings: string[] = [];
      const warn = vi.spyOn(console, "warn").mockImplementation((...values: unknown[]) => {
        warnings.push(values.map(String).join(" "));
      });
      let error: Error;
      try {
        error = await failure(root);
      } finally {
        warn.mockRestore();
      }

      expect(error.name).toBe("ResuxCompileError");
      expect(error.message).toContain(`"${key}" is a built-in module, not a config key`);
      expect(error.message).toContain(`modules: [["resux:${key}", { ... }]]`);
      // Not warned about, refused: the warning it replaces invited the reader to ignore it, and a key naming a built-in
      // module is never a module's own key.
      expect(warnings.join("\n")).not.toContain(`"${key}"`);
    }
  }, 60_000);

  it("still refuses it when the module is listed by name, because the top-level key is still read by nothing", async () => {
    // The shape people write after reading the warning: they add the module and keep the key. `resux:security` has no
    // meta.configKey, so nothing reads `security:` here either - measured before this gate: warning, no CSP header.
    const root = await createProject(`export default defineResuxConfig({
  modules: ["resux:security"],
  security: { contentSecurityPolicy: "default-src 'self'" },
});
`);
    const error = await failure(root);

    expect(error.message).toContain('"security" is a built-in module, not a config key');
    expect(error.message).toContain('modules: [["resux:security", { ... }]]');
  }, 60_000);

  it("builds when a module claims the name, and hands it the top-level options", async () => {
    // The exemption is the claim path, not the name: a module that declares meta.configKey reads the key, so the same
    // config that fails above is correct here.
    const root = await createProject(
      `export default defineResuxConfig({
  modules: ["./modules/claim.ts"],
  security: { marker: "from-the-top-level-key" },
});
`,
      {
        "modules/claim.ts": `export default defineResuxModule({
  meta: { configKey: "security" },
  setup(options, resux) {
    resux.addRouteRule("/**", { headers: { "x-claimed": String(options.marker) } });
  },
});
`,
      },
    );

    await buildProject(root);

    const manifest = await import(`${pathToFileURL(path.join(root, ".resux", "server", "manifest.mjs")).href}?t=${Date.now()}`);
    expect(manifest.routeRules["/**"].headers["x-claimed"]).toBe("from-the-top-level-key");
  }, 60_000);

  it("refuses it on every build, not once per process", async () => {
    // The warning it sits next to is remembered for the life of the process (warnedConfigKeys). A build error cannot
    // share that set: a watch-mode rebuild would pass where a cold build fails. Two builds in one process, both must
    // refuse - with the shared set the second one prints nothing and the build goes through.
    const first = await createProject(`export default defineResuxConfig({
  security: { route: "/**" },
});
`);
    const second = await createProject(`export default defineResuxConfig({
  security: { route: "/**" },
});
`);

    await expect(buildProject(first)).rejects.toThrow(/built-in module, not a config key/);
    await expect(buildProject(second)).rejects.toThrow(/built-in module, not a config key/);
  }, 60_000);
});
