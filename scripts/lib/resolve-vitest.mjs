import { existsSync } from "node:fs";
import path from "node:path";

// Resolve the vitest runner once, to a command that can actually be spawned, instead of handing every chunk a bare
// "npx". Two reasons, both learned the hard way:
//
// 1. On Windows a bare "npx" is "npx.cmd", and spawnSync without a shell cannot run it, so every chunk comes back with
//    no exit status at all and the run records "exit=null" rather than a result. Running vitest's own entry point
//    through the node that is already running this script removes the shim from the path.
// 2. A bare name is a PATH lookup, and a directory earlier in PATH can answer it. The absolute entry point cannot be.
//
// Returns { command, args }: a JavaScript entry point runs through node, a plain executable runs as it is.
export function resolveVitestCommand({
  repo = process.cwd(),
  env = process.env,
  execPath = process.execPath,
  fileExists = existsSync,
  platform = process.platform,
} = {}) {
  const override = env.RX_VITEST;
  if (override) {
    // A path to a .js/.mjs file is an entry point and runs through node; anything else is the command itself.
    if (override.endsWith(".js") || override.endsWith(".mjs")) {
      return { command: execPath, args: [path.resolve(repo, override)] };
    }
    return { command: override, args: [] };
  }
  const entry = path.join(repo, "node_modules", "vitest", "vitest.mjs");
  if (fileExists(entry)) {
    return { command: execPath, args: [entry] };
  }
  // Nothing local to run: fall back to the package runner, named the way the platform needs it named.
  return { command: platform === "win32" ? "npx.cmd" : "npx", args: [] };
}
