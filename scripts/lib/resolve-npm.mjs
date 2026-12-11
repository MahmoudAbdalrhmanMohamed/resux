import { existsSync } from "node:fs";
import path from "node:path";

// Resolve npm once, to an absolute path, instead of letting every spawn search PATH for a bare "npm". A directory
// earlier in PATH can then answer the call, which is what the PATH rule is about. npm sets npm_execpath for the
// process it starts, and that value is the most specific answer available; the node running this script sits next to
// npm's own bin directory, which is the fallback.
//
// Returns { command, args }: a JavaScript entry point has to run through node, a shell shim runs as it is.
export function resolveNpmCommand(
  env = process.env,
  execPath = process.execPath,
  fileExists = existsSync,
  platform = process.platform,
) {
  const fromEnv = env.npm_execpath;
  if (fromEnv && path.isAbsolute(fromEnv) && fileExists(fromEnv)) {
    return fromEnv.endsWith(".js") ? { command: execPath, args: [fromEnv] } : { command: fromEnv, args: [] };
  }
  const binName = platform === "win32" ? "npm.cmd" : "npm";
  const besideNode = path.join(path.dirname(execPath), binName);
  if (fileExists(besideNode)) {
    return { command: besideNode, args: [] };
  }
  return { command: binName, args: [] };
}
