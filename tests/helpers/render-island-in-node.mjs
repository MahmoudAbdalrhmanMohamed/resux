// Renders one island the way the server does, in a plain Node process: the bundled entry once, then the renderer off the
// manifest it exports. A test that imports the bundle inside the test runner instead measures the runner too - it can
// hold one file under a second module URL when the app root has two spellings, which the server never does.
import console from "node:console";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const [bundleDir, islandName] = process.argv.slice(2);
const manifest = await import(pathToFileURL(path.join(bundleDir, "index.mjs")).href);
const render = manifest.vueIslandRenderers?.[islandName];
if (typeof render !== "function") {
  console.error(`no server renderer for island ${islandName}`);
  process.exit(2);
}
process.stdout.write(await render({}));
