import { existsSync } from "node:fs";

// git by absolute path, never by name. A bare "git" is resolved through PATH, which a caller can write to, and Sonar rates
// that as a vulnerability on new code (javascript:S4036) - it flagged every spawn in scripts/deps-recut.mjs. The fixed
// locations cover the runners, the usual Linux and macOS layouts, and Git for Windows, and a machine with none of them
// says so instead of picking up whatever PATH happens to offer first.
const CANDIDATES = [
  "/usr/bin/git",
  "/bin/git",
  "/usr/local/bin/git",
  "/opt/homebrew/bin/git",
  String.raw`C:\Program Files\Git\cmd\git.exe`,
  String.raw`C:\Program Files (x86)\Git\cmd\git.exe`,
];

export function resolveGitCommand() {
  const found = CANDIDATES.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error(`No git at any of ${CANDIDATES.join(", ")}; the recut needs one to read and push the branch.`);
  }
  return found;
}
