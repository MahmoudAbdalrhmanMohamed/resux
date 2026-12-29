import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  findApplicationRootFromModule,
  findShippedConfigFromModule,
  recordBuildPolicyProvenance,
} from "../src/halal-core/config.js";

// A netlify deploy of 1.20.0 started its function and then failed every request, because the function-preset layout was
// read as if it were the node one. The function ships its build directory inside itself:
//
//   <app>/.netlify/functions-internal/server/{server.mjs, chunks/, .resux/{halal-report.json, server/{config.mjs,...}}}
//
// The directory above that is the platform's, not the app's. These cases pin the two resolutions that were wrong: the
// application root, and where the shipped policy config is looked for. Both are asserted on the layout, not on a string.

const roots: string[] = [];
async function functionPresetArtifact(options: { provenance?: boolean } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-fn-artifact-"));
  roots.push(root);
  const functionRoot = path.join(root, ".netlify", "functions-internal", "server");
  const buildDir = path.join(functionRoot, ".resux");
  const serverDir = path.join(buildDir, "server");
  await mkdir(path.join(serverDir, "chunks", "raw"), { recursive: true });
  await mkdir(path.join(functionRoot, "chunks", "raw"), { recursive: true });
  await writeFile(path.join(serverDir, "config.mjs"), "export default { halal: { strict: true } };\n", "utf8");
  await writeFile(path.join(serverDir, "chunks", "raw", "config.mjs"), "export default {};\n", "utf8");
  await writeFile(path.join(functionRoot, "chunks", "raw", "config.mjs"), "export default {};\n", "utf8");
  await writeFile(path.join(functionRoot, "server.mjs"), "export { default } from './main.mjs';\n", "utf8");
  await writeFile(path.join(functionRoot, "main.mjs"), "export default () => {};\n", "utf8");
  await writeFile(path.join(buildDir, "halal-report.json"), JSON.stringify({ reportFormat: 2, requireAuthenticated: false, status: "allowed" }), "utf8");
  if (options.provenance !== false) {
    recordBuildPolicyProvenance(root, serverDir);
  }
  return { root, functionRoot, buildDir, serverDir };
}

describe("a function-preset artifact resolves its own layout", () => {
  it("takes the server directory that carries .resux as the application root", async () => {
    const { functionRoot } = await functionPresetArtifact();
    // Started from the function directory, which is what the bundled handler does.
    expect(findApplicationRootFromModule(functionRoot)).toBe(functionRoot);
    // Started from the installed package inside it, which is what a function with node_modules does.
    expect(findApplicationRootFromModule(path.join(functionRoot, "node_modules", "resuxjs", "dist", "halal-core"))).toBe(functionRoot);
  });

  it("keeps the node preset's application root one level above .output", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-node-artifact-"));
    roots.push(root);
    const serverDir = path.join(root, ".output", "server");
    await mkdir(path.join(serverDir, "chunks", "raw"), { recursive: true });
    await writeFile(path.join(serverDir, "index.mjs"), "export default () => {};\n", "utf8");
    await writeFile(path.join(serverDir, "chunks", "raw", "config.mjs"), "export default {};\n", "utf8");
    expect(findApplicationRootFromModule(serverDir)).toBe(root);
  });

  it("finds the shipped policy config inside the function, not above it", async () => {
    const { functionRoot, serverDir } = await functionPresetArtifact();
    const found = findShippedConfigFromModule(path.join(functionRoot, "node_modules", "resuxjs", "dist", "halal-core"), [".output", ".resux"]);
    expect(found.kind).toBe("found");
    expect(found.kind === "found" && found.file).toBe(path.join(serverDir, "config.mjs"));
  });

  it("does not read the nested directory as the artifact without the build's provenance", async () => {
    const { functionRoot } = await functionPresetArtifact({ provenance: false });
    const found = findShippedConfigFromModule(path.join(functionRoot, "node_modules", "resuxjs", "dist", "halal-core"), [".output", ".resux"]);
    // The shape test still sees a build output, and without the record it is refused rather than read.
    expect(found.kind).toBe("unverified");
  });
});
