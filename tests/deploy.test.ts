import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyDeploymentPostBuild, resolveDeployment } from "../src/deploy/index.js";

async function createTempApp(prefix: string): Promise<string> {
  const root = path.join(os.tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(root, { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "resux-temp-app", private: true }, null, 2),
    "utf8",
  );
  return root;
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function scaffoldMinimalResuxRuntime(root: string): Promise<void> {
  const frameworkRoot = path.join(root, "node_modules", "resuxjs");
  await mkdir(path.join(frameworkRoot, "dist"), { recursive: true });
  await writeFile(
    path.join(frameworkRoot, "package.json"),
    JSON.stringify({
      name: "resuxjs",
      version: "1.0.0",
      type: "module",
      main: "./dist/index.js",
      exports: {
        ".": "./dist/index.js",
        "./node": "./dist/node.js",
        "./package.json": "./package.json",
      },
    }, null, 2),
    "utf8",
  );
  await writeFile(path.join(frameworkRoot, "dist", "index.js"), "export const runtime = true;\n", "utf8");
  await writeFile(path.join(frameworkRoot, "dist", "node.js"), "export const nodeRuntime = true;\n", "utf8");
}

async function scaffoldVercelBuildLayout(root: string): Promise<string> {
  const functionRoot = path.join(root, ".vercel", "output", "functions", "[...].func");
  await mkdir(path.join(root, ".vercel", "output", "static"), { recursive: true });
  await mkdir(functionRoot, { recursive: true });

  await mkdir(path.join(root, ".resux", "client"), { recursive: true });
  await writeFile(path.join(root, ".resux", "client", "runtime-client.mjs"), "export {};\n", "utf8");

  await mkdir(path.join(root, ".resux", "server"), { recursive: true });
  await writeFile(path.join(root, ".resux", "server", "manifest.mjs"), "export {};\n", "utf8");
  await writeFile(
    path.join(root, ".resux", "halal-report.json"),
    JSON.stringify({ status: "pass", signature: "hmac-sha256:test" }, null, 2),
    "utf8",
  );
  await scaffoldMinimalResuxRuntime(root);

  return functionRoot;
}

async function scaffoldSharpPackages(root: string): Promise<void> {
  const sharpRoot = path.join(root, "node_modules", "sharp");
  await mkdir(sharpRoot, { recursive: true });
  await writeFile(
    path.join(sharpRoot, "package.json"),
    JSON.stringify({
      name: "sharp",
      version: "1.0.0",
      type: "commonjs",
      exports: {
        ".": {
          require: "./dist/index.cjs",
          import: "./dist/index.mjs",
        },
      },
      dependencies: {
        "dep-a": "1.0.0",
      },
      optionalDependencies: {
        "@img/sharp-linux-x64": "1.0.0",
      },
    }, null, 2),
    "utf8",
  );
  await mkdir(path.join(sharpRoot, "dist"), { recursive: true });
  await writeFile(path.join(sharpRoot, "dist", "index.cjs"), "module.exports = {};\n", "utf8");
  await writeFile(path.join(sharpRoot, "dist", "index.mjs"), "export default {};\n", "utf8");

  const depARoot = path.join(root, "node_modules", "dep-a");
  await mkdir(depARoot, { recursive: true });
  await writeFile(
    path.join(depARoot, "package.json"),
    JSON.stringify({
      name: "dep-a",
      version: "1.0.0",
    }, null, 2),
    "utf8",
  );

  const platformRoot = path.join(root, "node_modules", "@img", "sharp-linux-x64");
  await mkdir(platformRoot, { recursive: true });
  await writeFile(
    path.join(platformRoot, "package.json"),
    JSON.stringify({
      name: "@img/sharp-linux-x64",
      version: "1.0.0",
    }, null, 2),
    "utf8",
  );
}

async function scaffoldFrameworkScopedSharpPackages(root: string): Promise<void> {
  const frameworkRoot = path.join(root, "node_modules", "resuxjs");
  await mkdir(frameworkRoot, { recursive: true });
  await writeFile(
    path.join(frameworkRoot, "package.json"),
    JSON.stringify({
      name: "resuxjs",
      version: "1.0.0",
      dependencies: {
        sharp: "1.0.0",
      },
    }, null, 2),
    "utf8",
  );

  const frameworkNodeModules = path.join(frameworkRoot, "node_modules");
  const sharpRoot = path.join(frameworkNodeModules, "sharp");
  await mkdir(sharpRoot, { recursive: true });
  await writeFile(
    path.join(sharpRoot, "package.json"),
    JSON.stringify({
      name: "sharp",
      version: "1.0.0",
      dependencies: {
        "dep-a": "1.0.0",
      },
      optionalDependencies: {
        "@img/sharp-linux-x64": "1.0.0",
      },
    }, null, 2),
    "utf8",
  );

  const depARoot = path.join(frameworkNodeModules, "dep-a");
  await mkdir(depARoot, { recursive: true });
  await writeFile(
    path.join(depARoot, "package.json"),
    JSON.stringify({
      name: "dep-a",
      version: "1.0.0",
    }, null, 2),
    "utf8",
  );

  const platformRoot = path.join(frameworkNodeModules, "@img", "sharp-linux-x64");
  await mkdir(platformRoot, { recursive: true });
  await writeFile(
    path.join(platformRoot, "package.json"),
    JSON.stringify({
      name: "@img/sharp-linux-x64",
      version: "1.0.0",
    }, null, 2),
    "utf8",
  );
}

describe("deployment resolution", () => {
  it("defaults auto mode to node for local builds even if vercel.json exists", async () => {
    const root = await createTempApp("resux-deploy-local");
    await writeFile(
      path.join(root, "vercel.json"),
      JSON.stringify({ framework: "nitro" }, null, 2),
      "utf8",
    );

    const resolved = await resolveDeployment(root, path.join(root, ".resux"), {});
    expect(resolved.target).toBe("node");
    expect(resolved.reason).toBe("default node target");
  });

  it("detects vercel preset when vercel runtime environment variables exist", async () => {
    const root = await createTempApp("resux-deploy-vercel-env");
    const resolved = await resolveDeployment(
      root,
      path.join(root, ".resux"),
      { VERCEL: "1", VERCEL_ENV: "preview" } as NodeJS.ProcessEnv,
    );

    expect(resolved.target).toBe("vercel");
    expect(resolved.nitroPreset).toBe("vercel");
    expect(resolved.reason).toContain("environment provider");
  });

  it("honors explicit deploy.target from resux config in local mode", async () => {
    const root = await createTempApp("resux-deploy-explicit");
    await writeFile(
      path.join(root, "resux.config.ts"),
      `export default defineResuxConfig({
  deploy: {
    target: "vercel"
  }
});`,
      "utf8",
    );

    const resolved = await resolveDeployment(root, path.join(root, ".resux"), {});
    expect(resolved.target).toBe("vercel");
    expect(resolved.reason).toBe("resux.config deploy.target");
  });
});

describe("a stale build output does not decide the next build's target", () => {
  async function withStaleStaticConfig(root: string): Promise<void> {
    await mkdir(path.join(root, ".resux", "server"), { recursive: true });
    await writeFile(
      path.join(root, ".resux", "server", "config.mjs"),
      'export default { deploy: { target: "static" } };\n',
      "utf8",
    );
  }

  it("targets node when the config configures nothing, and does not name the config as the source", async () => {
    const root = await createTempApp("resux-deploy-stale-static");
    await withStaleStaticConfig(root);
    await writeFile(
      path.join(root, "resux.config.ts"),
      "export default defineResuxConfig({\n  modules: []\n})\n",
      "utf8",
    );

    const resolved = await resolveDeployment(root, path.join(root, ".resux"), {});
    expect(resolved.target).toBe("node");
    expect(resolved.reason).toBe("default node target");
    expect(resolved.isProductionDeployment).toBe(false);
  });

  it("names the previous build's compiled config when that is where the target came from", async () => {
    const root = await createTempApp("resux-deploy-compiled-only");
    await withStaleStaticConfig(root);

    const resolved = await resolveDeployment(root, path.join(root, ".resux"), {});
    expect(resolved.target).toBe("static");
    expect(resolved.reason).toContain("previous build's compiled config");
    expect(resolved.reason).not.toContain("resux.config");
  });
});

describe("vercel post-build dependencies", () => {
  it("copies sharp runtime packages when package.json is hidden by exports", async () => {
    const root = await createTempApp("resux-deploy-vercel-sharp");
    const functionRoot = await scaffoldVercelBuildLayout(root);
    await scaffoldSharpPackages(root);

    await applyDeploymentPostBuild({
      appRoot: root,
      outDir: path.join(root, ".resux"),
      env: {} as NodeJS.ProcessEnv,
      nitroPreset: "vercel",
      target: "vercel",
    });

    expect(await fileExists(path.join(functionRoot, "node_modules", "sharp", "package.json"))).toBe(true);
    expect(await fileExists(path.join(functionRoot, "node_modules", "dep-a", "package.json"))).toBe(true);
    expect(await fileExists(path.join(functionRoot, "node_modules", "@img", "sharp-linux-x64", "package.json"))).toBe(true);
  });

  it("resolves sharp from installed resux framework dependencies when app root has no direct sharp", async () => {
    const root = await createTempApp("resux-deploy-vercel-framework-sharp");
    const functionRoot = await scaffoldVercelBuildLayout(root);
    await scaffoldFrameworkScopedSharpPackages(root);

    await applyDeploymentPostBuild({
      appRoot: root,
      outDir: path.join(root, ".resux"),
      env: {} as NodeJS.ProcessEnv,
      nitroPreset: "vercel",
      target: "vercel",
    });

    expect(await fileExists(path.join(functionRoot, "node_modules", "sharp", "package.json"))).toBe(true);
    expect(await fileExists(path.join(functionRoot, "node_modules", "dep-a", "package.json"))).toBe(true);
    expect(await fileExists(path.join(functionRoot, "node_modules", "@img", "sharp-linux-x64", "package.json"))).toBe(true);
  });

  it("throws a clear error when sharp cannot be resolved for vercel output", async () => {
    const root = await createTempApp("resux-deploy-vercel-no-sharp");
    await scaffoldVercelBuildLayout(root);

    await expect(
      applyDeploymentPostBuild({
        appRoot: root,
        outDir: path.join(root, ".resux"),
        env: {} as NodeJS.ProcessEnv,
        nitroPreset: "vercel",
        target: "vercel",
      }),
    ).rejects.toThrow('requires "sharp"');
  });
});


describe("vercel static asset packaging", () => {
  it("copies app assets into the Vercel static output", async () => {
    const root = await createTempApp("resux-deploy-vercel-assets");
    await scaffoldVercelBuildLayout(root);
    await scaffoldSharpPackages(root);
    await mkdir(path.join(root, "assets", "footer"), { recursive: true });
    await writeFile(path.join(root, "assets", "logo.webp"), "logo", "utf8");
    await writeFile(path.join(root, "assets", "footer", "footer.webp"), "footer", "utf8");

    await applyDeploymentPostBuild({
      appRoot: root,
      outDir: path.join(root, ".resux"),
      env: {} as NodeJS.ProcessEnv,
      nitroPreset: "vercel",
      target: "vercel",
    });

    expect(await fileExists(path.join(root, ".vercel", "output", "static", "assets", "logo.webp"))).toBe(true);
    expect(await fileExists(path.join(root, ".vercel", "output", "static", "assets", "footer", "footer.webp"))).toBe(true);
  });
});

describe("vercel output with two catch-all functions", () => {
  // Nitro emits a catch-all function for its handler and one for its fallback, and the route table lists both. Vercel
  // evaluates routes in order, so the second catch-all can never match: a scaffolded app's deployment used to carry two
  // identical copies of the whole server (73 MB each on 1.15.0) where only the first was ever invoked.
  async function scaffoldTwoCatchAllFunctions(root: string): Promise<void> {
    const functionsDir = path.join(root, ".vercel", "output", "functions");
    await mkdir(path.join(root, ".vercel", "output", "static"), { recursive: true });
    for (const name of ["[...].func", "__fallback.func"]) {
      const functionRoot = path.join(functionsDir, name);
      await mkdir(functionRoot, { recursive: true });
      await writeFile(path.join(functionRoot, "index.mjs"), "export default () => {};\n", "utf8");
    }
    await writeFile(
      path.join(root, ".vercel", "output", "config.json"),
      JSON.stringify({
        version: 3,
        routes: [
          { handle: "filesystem" },
          { src: "/(?:.*)", dest: "/[...]" },
          { src: "/(.*)", dest: "/__fallback" },
        ],
      }, null, 2),
      "utf8",
    );

    await mkdir(path.join(root, ".resux", "client"), { recursive: true });
    await writeFile(path.join(root, ".resux", "client", "runtime-client.mjs"), "export {};\n", "utf8");
    await mkdir(path.join(root, ".resux", "server"), { recursive: true });
    await writeFile(path.join(root, ".resux", "server", "manifest.mjs"), "export {};\n", "utf8");
    await writeFile(
      path.join(root, ".resux", "halal-report.json"),
      JSON.stringify({ status: "pass", signature: "hmac-sha256:test" }, null, 2),
      "utf8",
    );
    await scaffoldMinimalResuxRuntime(root);
    await scaffoldSharpPackages(root);
  }

  it("keeps the function the first catch-all route reaches and drops the other with its route", async () => {
    const root = await createTempApp("resux-deploy-vercel-two-catchalls");
    await scaffoldTwoCatchAllFunctions(root);

    await applyDeploymentPostBuild({
      appRoot: root,
      outDir: path.join(root, ".resux"),
      env: {} as NodeJS.ProcessEnv,
      nitroPreset: "vercel",
      target: "vercel",
    });

    const functionsDir = path.join(root, ".vercel", "output", "functions");
    expect(await fileExists(path.join(functionsDir, "[...].func", "index.mjs"))).toBe(true);
    expect(await fileExists(path.join(functionsDir, "__fallback.func"))).toBe(false);

    const config = JSON.parse(
      await readFile(path.join(root, ".vercel", "output", "config.json"), "utf8"),
    ) as { routes: Array<Record<string, unknown>> };
    const catchAllRoutes = config.routes.filter((route) => typeof route.dest === "string");
    expect(catchAllRoutes).toEqual([{ src: "/(?:.*)", dest: "/[...]" }]);
    // The function the deployment can still reach keeps everything it needs.
    expect(await fileExists(path.join(functionsDir, "[...].func", "node_modules", "sharp", "package.json"))).toBe(true);
  });

  it("leaves both routes and the surviving function alone when the first catch-all's function is missing", async () => {
    const root = await createTempApp("resux-deploy-vercel-first-catchall-missing");
    await scaffoldTwoCatchAllFunctions(root);
    const functionsDir = path.join(root, ".vercel", "output", "functions");
    // The layout an interrupted copy leaves: both routes are listed, and only the second catch-all's function is on
    // disk. The first catch-all is the one that is reachable by the route table, so taking it on trust deleted the only
    // function that existed and kept the route that points at the missing one.
    await rm(path.join(functionsDir, "[...].func"), { recursive: true, force: true });

    await applyDeploymentPostBuild({
      appRoot: root,
      outDir: path.join(root, ".resux"),
      env: {} as NodeJS.ProcessEnv,
      nitroPreset: "vercel",
      target: "vercel",
    });

    expect(await fileExists(path.join(functionsDir, "__fallback.func", "index.mjs"))).toBe(true);

    const config = JSON.parse(
      await readFile(path.join(root, ".vercel", "output", "config.json"), "utf8"),
    ) as { routes: Array<Record<string, unknown>> };
    const catchAllRoutes = config.routes.filter((route) => typeof route.dest === "string");
    expect(catchAllRoutes).toEqual([
      { src: "/(?:.*)", dest: "/[...]" },
      { src: "/(.*)", dest: "/__fallback" },
    ]);
  });

  it("keeps both functions when both are reached by their own routes", async () => {
    const root = await createTempApp("resux-deploy-vercel-two-reachable");
    await scaffoldTwoCatchAllFunctions(root);
    const functionsDir = path.join(root, ".vercel", "output", "functions");
    await writeFile(
      path.join(root, ".vercel", "output", "config.json"),
      JSON.stringify({
        version: 3,
        routes: [
          { handle: "filesystem" },
          { src: "^/api/(.*)$", dest: "/__fallback" },
          { src: "/(?:.*)", dest: "/[...]" },
        ],
      }, null, 2),
      "utf8",
    );

    await applyDeploymentPostBuild({
      appRoot: root,
      outDir: path.join(root, ".resux"),
      env: {} as NodeJS.ProcessEnv,
      nitroPreset: "vercel",
      target: "vercel",
    });

    expect(await fileExists(path.join(functionsDir, "__fallback.func", "index.mjs"))).toBe(true);
    expect(await fileExists(path.join(functionsDir, "[...].func", "index.mjs"))).toBe(true);
  });
});
