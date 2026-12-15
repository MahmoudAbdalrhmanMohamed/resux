#!/usr/bin/env node
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

// A message from the creator is an answer, not a crash: print it once and exit non-zero. Resolving the framework is the
// one thing that can fail before the creator runs, and it fails the same way for the person at the terminal, so the
// catch covers both instead of printing a stack trace for either.
try {
  const require = createRequire(import.meta.url);
  const createEntry = require.resolve("resuxjs/create");
  const { runCreateResux } = await import(pathToFileURL(createEntry).href);
  await runCreateResux(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
