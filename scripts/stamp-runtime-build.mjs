#!/usr/bin/env node
// Last step of `npm run build`. A build that reaches this file ran to completion, so the stamp is the
// only evidence scripts/check-runtime-regexes.mjs trusts: it must be newer than the newest file under
// src/runtime, or the check refuses to measure what may be a previous build.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(repoRoot, "dist");
mkdirSync(distDir, { recursive: true });
writeFileSync(
  path.join(distDir, "runtime-build-stamp.json"),
  `${JSON.stringify({ builtAt: new Date().toISOString(), pid: process.pid }, null, 2)}\n`,
);
