#!/usr/bin/env node
import { runCreateResux } from "./create.js";

// Every error the creator throws is a message it wrote for the person at the terminal, and the abort it handles itself
// never reaches this point. Print the message once and exit non-zero, instead of letting an unhandled rejection print a
// stack trace over the prompt.
try {
  await runCreateResux(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
