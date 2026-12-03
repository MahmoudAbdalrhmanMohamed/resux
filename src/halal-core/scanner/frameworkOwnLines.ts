import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIN_LINE_LENGTH = 6;
const MAX_FRAMEWORK_FILE_BYTES = 8_000_000;

let cachedHashes: Set<string> | null = null;

function hashLine(line: string): string {
  return createHash("sha256").update(line).digest("hex");
}

function findFrameworkRoot(): string | null {
  let current = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    const manifest = path.join(current, "package.json");
    if (existsSync(manifest)) {
      try {
        if (JSON.parse(readFileSync(manifest, "utf8")).name === "resuxjs") {
          return current;
        }
      } catch {
        return null;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return null;
}

function collectJavaScriptFiles(directory: string, found: string[]): void {
  let entries: string[];
  try {
    entries = readdirSync(directory).sort();
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(directory, entry);
    let stats;
    try {
      stats = statSync(full);
    } catch {
      continue;
    }
    if (stats.isDirectory()) {
      if (entry !== "node_modules") {
        collectJavaScriptFiles(full, found);
      }
    } else if (/\.(?:js|mjs|cjs)$/.test(entry) && !entry.endsWith(".d.ts") && stats.size <= MAX_FRAMEWORK_FILE_BYTES) {
      found.push(full);
    }
  }
}

/**
 * SHA-256 hashes of every trimmed line of Resux's own published JavaScript (`dist`). The built-output scan uses
 * them to leave out the framework's own rule dictionaries, which a serverless target bundles into the server
 * file. If `dist` cannot be found the set is empty and nothing is left out.
 */
export function getFrameworkOwnLineHashes(): Set<string> {
  if (cachedHashes) {
    return cachedHashes;
  }
  const hashes = new Set<string>();
  const root = findFrameworkRoot();
  const dist = root ? path.join(root, "dist") : null;
  if (dist && existsSync(dist)) {
    const files: string[] = [];
    collectJavaScriptFiles(dist, files);
    for (const file of files) {
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (line.length >= MIN_LINE_LENGTH) {
          hashes.add(hashLine(line));
        }
      }
    }
  }
  cachedHashes = hashes;
  return hashes;
}

/**
 * Blanks each line that is byte-for-byte (after trimming) a line of the framework's own published code. Every
 * other line is kept, so project code and other dependencies are scanned in full, and a changed rule line no
 * longer matches and is scanned too.
 */
export function withoutFrameworkOwnLines(text: string, hashes: Set<string> = getFrameworkOwnLineHashes()): string {
  if (hashes.size === 0) {
    return text;
  }
  return text
    .split("\n")
    .map((raw) => {
      const line = raw.trim();
      return line.length >= MIN_LINE_LENGTH && hashes.has(hashLine(line)) ? "" : raw;
    })
    .join("\n");
}
