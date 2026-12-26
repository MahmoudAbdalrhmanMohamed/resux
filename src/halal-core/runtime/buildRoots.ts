import { realpathSync } from "node:fs";

/**
 * Every spelling a build root can carry in text a build wrote: the path the caller holds, and the real path it resolves
 * to.
 *
 * A root reached through a link is one directory and two strings. macOS runs its temporary directories that way -
 * `os.tmpdir()` answers `/var/folders/...`, whose realpath is `/private/var/folders/...`, because `/var` is a link into
 * `/private` - so a build there is handed one spelling and writes the other. Any project opened through a link has the
 * same shape on any platform. A pass that blanks one spelling leaves the other in the text, which is the same machine
 * value with the same rule firing on it: a clean build passed on Linux and failed on macOS in the two passes that read
 * this list, because on Linux the two spellings are one string.
 *
 * The real path is asked for once per spelling and remembered. The scanner asks for every file it reads and the runtime
 * guard asks on every request, and neither answer can change while the process runs. A spelling that does not resolve is
 * not remembered, so a root created after the first ask still gets its real path.
 */
export function buildRootSpellings(...roots: Array<string | undefined>): string[] {
  const spellings = new Set<string>();
  for (const root of roots) {
    if (!root) {
      continue;
    }
    spellings.add(root);
    const real = realPathOf(root);
    if (real) {
      spellings.add(real);
    }
  }
  return [...spellings];
}

const realPaths = new Map<string, string>();

function realPathOf(root: string): string | null {
  const known = realPaths.get(root);
  if (known !== undefined) {
    return known;
  }
  let answer: string;
  try {
    // `realpathSync.native` is the platform's own realpath, and on Windows it is also the one that answers the long
    // form rather than the 8.3 short name a temporary path can arrive in. The fallback is for a runtime without it.
    answer = realpathSync.native ? realpathSync.native(root) : realpathSync(root);
  } catch {
    return null;
  }
  realPaths.set(root, answer);
  return answer;
}
