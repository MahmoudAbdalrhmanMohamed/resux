// Serves a built node artifact the way a host does, and fails when a route answers 500 because a package the artifact
// imports was never shipped.
//
// 1.16.2 shipped exactly that: every route of a deployed app answered 500 with
//
//   Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'typescript'
//
// The artifact's package.json did not declare it, and the packaging walk did not copy it, because the module that
// imports it sat behind a lazy import on the runtime entry's graph. Every check in this repo stayed green: the tests
// run against the checkout, and the checkout has typescript in node_modules, so the failure only existed in a
// deployment. This check is the deployment.
//
//   node scripts/test-deploy-artifact-serves.mjs            # report and check
//   node scripts/test-deploy-artifact-serves.mjs --json
//   node scripts/test-deploy-artifact-serves.mjs --tarball <path>   # check a released tarball instead of this tree
//
// Needs a build (`npm run build`) unless --tarball names a released package, and needs the registry for the app's other
// dependencies. No browser.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const json = process.argv.includes("--json");
const repoRoot = path.resolve(import.meta.dirname, "..");
const tarballFlag = process.argv.indexOf("--tarball");
const releasedTarball = tarballFlag === -1 ? null : path.resolve(process.argv[tarballFlag + 1] ?? "");
const routes = ["/", "/api/halal-probe", "/probe-island", "/probe-images"];
const imageRoute = "/__resux/image?src=/probe.png&w=32&format=webp";

// A server route that imports the halal API. The artifact has to carry what this route reaches - the scanner, and the
// compiler the scanner imports - and nothing on the framework's own runtime entry says so. 1.16.2 answered 500 on every
// route of an app like this, including "/", because the server bundle loads at startup and one unresolvable import takes
// the whole function down.
const halalRoute = `import { evaluateRules } from "resuxjs/halal";

export default defineEventHandler(() => {
  try {
    const report = evaluateRules({
      routes: ["/api/halal-probe"],
      pages: [],
      components: [],
      metadata: { title: "probe", description: "probe" },
      envNames: [],
      dependencies: {},
      i18nWords: [],
      contentTexts: [],
      endpoints: [],
    }, {});
    return { ok: true, blocked: Boolean(report?.blocked) };
  } catch (error) {
    console.error("[halal-probe]", error instanceof Error ? error.stack : String(error));
    throw error;
  }
});
`;
// An island the page renders eagerly, and a page that asks the image pipeline for a transformed URL. The first has to
// come back rendered rather than as a placeholder; the second has to make the build carry the optimizer, because the
// route exists in every app and only the app's own source says whether it is used.
const probeIsland = `<script setup lang="ts">
defineProps<{ label: string }>();
</script>

<template>
  <div class="probe-island"><span>probe-label: {{ label }}</span></div>
</template>
`;

const probeIslandPage = `<template>
  <main><h1>Island probe</h1><VueIsland name="ProbeIsland" :props="{ label: 'server' }" /></main>
</template>
`;

const probeImagesPage = `<script setup lang="ts">
const image = useResuxImage();
const src = image("/probe.png", { width: 32 });
</script>

<template>
  <main><h1>Image probe</h1><img :src="src" alt="probe" /></main>
</template>
`;

const probePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==";

const signingSecret = "resux-artifact-serves-secret-0123456789";

const report = { routes: [], failures: [], artifactBytes: 0, typescriptBytes: 0, vueGraphBytes: 0, imageOptimizerBytes: 0 };
const fail = (message) => {
  report.failures.push(message);
};

/** A tool by absolute path, from a fixed set of directories - the same rule scripts/test-deploy-artifact.mjs follows. */
function fixedTool(name) {
  const dirs = [path.dirname(process.execPath)];
  if (process.platform === "win32") {
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    dirs.push(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32"), path.join(programFiles, "Git", "usr", "bin"));
  } else {
    dirs.push("/usr/local/bin", "/usr/bin", "/bin");
  }
  const names = process.platform === "win32" ? [`${name}.cmd`, `${name}.exe`] : [name];
  for (const dir of dirs) {
    for (const candidate of names) {
      const full = path.join(dir, candidate);
      if (existsSync(full)) {
        return full;
      }
    }
  }
  console.error(`[serves] ${name} was not found in a fixed directory (${dirs.join(", ")}); this check does not search PATH.`);
  process.exit(1);
}

/** A free loopback port, taken before the build so the app can be told the origin it will be served from. */
async function reservePort() {
  const { createServer } = await import("node:net");
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

const temp = await mkdtemp(path.join(os.tmpdir(), "resux-serves-"));
const appRoot = path.join(temp, "app");
const isolatedRoot = path.join(temp, "deployed");
let tarball = releasedTarball;
const cleanUp = async () => {
  if (process.env.RESUX_KEEP) {
    console.error(`[serves] kept ${temp}`);
    return;
  }
  await rm(temp, { recursive: true, force: true });
  if (tarball && !releasedTarball) await rm(tarball, { force: true });
};

try {
  if (!tarball) {
    if (!existsSync(path.join(repoRoot, "dist", "create.js"))) {
      fail("missing dist/create.js. Run `npm run build` first.");
      throw new Error("no build");
    }
    const packed = spawnSync(fixedTool("npm"), ["pack", "--silent"], { cwd: repoRoot, encoding: "utf8" });
    if (packed.status !== 0) {
      fail(`npm pack failed:\n${packed.stderr ?? ""}${packed.stdout ?? ""}`);
      throw new Error("pack failed");
    }
    const name = (packed.stdout ?? "").split(/\r?\n/).map((line) => line.trim()).findLast(Boolean);
    tarball = path.resolve(repoRoot, name);
    if (!name || !existsSync(tarball)) {
      fail(`npm pack wrote no tarball (read "${name ?? ""}")`);
      throw new Error("no tarball");
    }
  }

  // A default-template app, installed the way a project installs: the framework from the tarball, every other
  // dependency from the registry. No symlink into this repo's node_modules - that is the false green this check exists
  // to refuse, because the checkout has packages the artifact does not.
  const created = spawnSync(process.execPath, [path.join(repoRoot, "dist", "create.js"), "app", "--template", "default", "--yes", "--no-install"], { cwd: temp, encoding: "utf8" });
  if (created.status !== 0) {
    fail(`scaffold failed:\n${created.stderr ?? ""}${created.stdout ?? ""}`);
    throw new Error("scaffold failed");
  }
  await mkdir(path.join(appRoot, "server", "api"), { recursive: true });
  await writeFile(path.join(appRoot, "server", "api", "halal-probe.ts"), halalRoute);
  await mkdir(path.join(appRoot, "islands", "vue"), { recursive: true });
  await writeFile(path.join(appRoot, "islands", "vue", "ProbeIsland.vue"), probeIsland);
  await writeFile(path.join(appRoot, "pages", "probe-island.vue"), probeIslandPage);
  await writeFile(path.join(appRoot, "pages", "probe-images.vue"), probeImagesPage);
  await mkdir(path.join(appRoot, "public"), { recursive: true });
  await writeFile(path.join(appRoot, "public", "probe.png"), Buffer.from(probePng, "base64"));

  const manifestPath = path.join(appRoot, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.dependencies = { ...(manifest.dependencies ?? {}), resuxjs: `file:${tarball}` };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const installed = spawnSync(fixedTool("npm"), ["install", "--no-audit", "--no-fund"], { cwd: appRoot, encoding: "utf8" });
  if (installed.status !== 0) {
    fail(`installing the app failed:\n${installed.stderr ?? ""}${installed.stdout ?? ""}`);
    throw new Error("install failed");
  }

  // The port is decided before the build, not after it: the app has to state its own origin, and the media endpoint
  // resolves a same-origin source against it. Serving a production artifact on loopback without that statement is the
  // shape a deployment does not have and this check used to pass only because the carve-out was open.
  const servePort = await reservePort();
  // Added to the template's own config, not written over it: that file carries the modules this app needs - security,
  // performance, fonts - along with the head links and the public runtime config, and an artifact check that builds an
  // app with none of them is checking a different app.
  const configPath = path.join(appRoot, "resux.config.ts");
  const configSource = await readFile(configPath, "utf8");
  await writeFile(
    configPath,
    configSource.replace(/export default (defineResuxConfig\(\s*)?\{/, (match, wrapper) =>
      `export default ${wrapper ?? ""}{\n  siteUrl: ${JSON.stringify(`http://127.0.0.1:${servePort}`)},`),
    "utf8",
  );

  const built = spawnSync(process.execPath, [path.join(appRoot, "node_modules", "resuxjs", "dist", "bin.js"), "build"], {
    cwd: appRoot,
    encoding: "utf8",
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: signingSecret },
  });
  if (built.status !== 0) {
    fail(`the build failed:\n${built.stderr ?? ""}${built.stdout ?? ""}`);
    throw new Error("build failed");
  }

  // The deployment shape: the artifact, the build's own records, and the app's own install. Nothing above it has a
  // node_modules, so a package the artifact forgot cannot be found by walking up from here.
  await mkdir(isolatedRoot, { recursive: true });
  await cp(path.join(appRoot, ".output"), path.join(isolatedRoot, ".output"), { recursive: true });
  await cp(path.join(appRoot, ".resux"), path.join(isolatedRoot, ".resux"), { recursive: true });
  await cp(path.join(appRoot, "package.json"), path.join(isolatedRoot, "package.json"));
  // Only the framework is copied beside the artifact, because that is what a host ships: the function bundle and the
  // framework it was built from. Copying the whole app install would let the artifact resolve a package it forgot from
  // the app's own node_modules - the false green this check exists to refuse, one directory further out.
  // The host merges the artifact's own packages and the framework into one node_modules beside the bundle; the app's
  // other dependencies are not shipped at all. That merge is what makes this the deployment rather than a checkout.
  const isolatedModules = path.join(isolatedRoot, "node_modules");
  await mkdir(isolatedModules, { recursive: true });
  const artifactModules = path.join(appRoot, ".output", "server", "node_modules");
  if (existsSync(artifactModules)) {
    for (const entry of await readdir(artifactModules)) {
      await cp(path.join(artifactModules, entry), path.join(isolatedModules, entry), { recursive: true });
    }
  }
  await cp(path.join(appRoot, "node_modules", "resuxjs"), path.join(isolatedModules, "resuxjs"), { recursive: true });
  // Only the app's DECLARED dependencies are shipped beside the artifact. Copying the whole production install is how a
  // package the artifact forgot got found from the app's own node_modules and a false green reached a PR body: an app
  // that names a package gets it, and anything else has to be carried by the build.
  const declaredDependencies = Object.keys(manifest.dependencies ?? {}).filter((name) => name !== "resuxjs");
  for (const name of declaredDependencies) {
    const from = path.join(appRoot, "node_modules", ...name.split("/"));
    if (!existsSync(from)) continue;
    const to = path.join(isolatedModules, ...name.split("/"));
    await mkdir(path.dirname(to), { recursive: true });
    if (!existsSync(to)) await cp(from, to, { recursive: true });
  }
  const serverEntry = path.join(isolatedRoot, ".output", "server", "index.mjs");
  if (!existsSync(serverEntry)) {
    fail("the build wrote no .output/server/index.mjs");
    throw new Error("no server entry");
  }

  const log = [];
  const child = spawn(process.execPath, [serverEntry], {
    cwd: isolatedRoot,
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: signingSecret, PORT: String(servePort), HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let port = 0;
  const started = new Promise((resolve) => {
    const onData = (chunk) => {
      const text = String(chunk);
      log.push(text);
      const match = text.match(/Listening on http:\/\/(?:[^:]+|\[[^\]]+\]):(\d+)/);
      if (match) {
        port = Number(match[1]);
        resolve(true);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", (chunk) => {
      log.push(String(chunk));
    });
    child.on("exit", (code) => {
      log.push(`[exit ${code}]`);
      resolve(false);
    });
    setTimeout(() => resolve(port > 0), 60000);
  });
  const listening = await started;

  if (!listening || port === 0) {
    fail(`the server did not start listening:\n${log.join("")}`);
  } else {
    for (const route of routes) {
      const response = await fetch(`http://127.0.0.1:${port}${route}`).catch((error) => ({ status: 0, text: async () => String(error) }));
      const body = await response.text();
      report.routes.push({ route, status: response.status });
      if (response.status !== 200) {
        fail(`${route} answered ${response.status}: ${body.replace(/\s+/g, " ").slice(0, 400)}`);
      }
      if (route === "/probe-island" && !/data-rx-vue-ssr/.test(body)) {
        fail("/probe-island served the placeholder instead of the rendered island: the artifact does not carry what the server renderer needs");
      }
      if (route === "/probe-island" && !/probe-label: server/.test(body)) {
        fail("/probe-island served a rendered island without its props: the label is not in the HTML");
      }
      if (/ERR_MODULE_NOT_FOUND|Cannot find package/.test(body)) {
        fail(`${route} answered with a module resolution error: ${body.slice(0, 400)}`);
      }
    }

    // The app's own source uses the image pipeline, so the build has to have carried the optimizer: a 501 here means
    // the artifact shipped without sharp even though a page asks for it.
    const imageResponse = await fetch(`http://127.0.0.1:${port}${imageRoute}`).catch((error) => ({ status: 0, headers: new Map(), text: async () => String(error) }));
    const imageType = imageResponse.headers?.get?.("content-type") ?? "";
    report.imageRoute = { status: imageResponse.status, contentType: imageType };
    if (imageResponse.status !== 200 || !/^image\//.test(imageType)) {
      const imageBody = await imageResponse.text?.().catch(() => "");
      fail(`the image route answered ${imageResponse.status} (${imageType}): ${String(imageBody).replace(/\s+/g, " ").slice(0, 300)}`);
    }
  }

  child.kill("SIGTERM");
  await new Promise((resolve) => {
    child.on("exit", resolve);
    setTimeout(resolve, 5000);
  });

  const output = log.join("");
  if (/ERR_MODULE_NOT_FOUND|Cannot find package/.test(output)) {
    fail(`the server log carries a module resolution error:\n${output.slice(0, 2000)}`);
  }
  if (report.failures.length > 0) {
    // A route that failed leaves its reason in the server's own output; without it the failure is just a number.
    fail(`the server log:\n${output.slice(-1500)}`);
  }
  report.artifactBytes = Number(
    (spawnSync(fixedTool("du"), ["-sb", path.join(isolatedRoot, ".output", "server")], { encoding: "utf8" }).stdout ?? "0").split(/\s+/)[0] ?? 0,
  );
  const sizeOf = (target) =>
    existsSync(target)
      ? Number((spawnSync(fixedTool("du"), ["-sb", target], { encoding: "utf8" }).stdout ?? "0").split(/\s+/)[0] ?? 0)
      : 0;
  report.typescriptBytes = sizeOf(path.join(isolatedModules, "typescript"));
  // The three things a build carries for an app that asks for them, measured one by one: a single cap on the whole
  // artifact only catches a regression bigger than the headroom, and the drift we chase is smaller than that.
  report.vueGraphBytes = sizeOf(path.join(isolatedModules, "vue")) + sizeOf(path.join(isolatedModules, "@vue"));
  report.imageOptimizerBytes = sizeOf(path.join(isolatedModules, "sharp"))
    + sizeOf(path.join(isolatedModules, "@img"))
    + sizeOf(path.join(isolatedModules, "detect-libc"))
    + sizeOf(path.join(isolatedModules, "semver"));
  // The ceiling is checked after the measurement, not before it: a compare against the initial zero passes every time.
  const budget = JSON.parse(await readFile(path.join(repoRoot, "deploy-artifact-budget.json"), "utf8"));
  for (const [key, measured, label] of [
    ["typescriptBytes", report.typescriptBytes, "typescript, the halal scanner's compiler"],
    ["vueGraphBytes", report.vueGraphBytes, "the vue and @vue graph, the island renderer"],
    ["imageOptimizerBytes", report.imageOptimizerBytes, "sharp with this host's platform pair, the image optimizer"],
  ]) {
    const ceiling = budget[key];
    if (typeof ceiling === "number" && measured >= ceiling) {
      fail(`${label}: ${measured} B is past its ${ceiling} B ceiling`);
    }
  }
  if (report.artifactBytes >= budget.halalAppServerBytes) {
    fail(`the halal app's artifact is ${report.artifactBytes} B, past the ${budget.halalAppServerBytes} B ceiling: the compiler and its graph are the expensive part, so a jump here is a regression in what a halal app ships`);
  }
} catch {
  // A failure already recorded a sentence; the reporting below turns it into the exit code.
} finally {
  await cleanUp();
}

if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log("\ndeployed artifact: routes served from an isolated copy\n");
  for (const route of report.routes) console.log(`${route.route.padEnd(12)} ${route.status}`);
  console.log(`\nartifact          ${report.artifactBytes} B under .output/server`);
  console.log(`typescript        ${report.typescriptBytes} B of it`);
  console.log(`vue graph         ${report.vueGraphBytes} B of it`);
  console.log(`image optimizer   ${report.imageOptimizerBytes} B of it`);
  console.log(`image route       ${report.imageRoute?.status ?? "-"} ${report.imageRoute?.contentType ?? ""}`);
}
if (report.failures.length > 0) {
  console.error(`\n${report.failures.length} deploy-artifact failure(s):`);
  for (const failure of report.failures) console.error(`  - ${failure}`);
  process.exitCode = 1;
}
