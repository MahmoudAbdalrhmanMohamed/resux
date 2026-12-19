#!/usr/bin/env node
// Runs an npm command with a wall-clock bound, and decides what a timed-out write means.
//
// The budgets in the publish job bound the waits it knows about; an npm command is a wait it did not: `npm view` with
// fetch flags still took 50 seconds against a registry that accepted the connection and never answered, because npm
// retries under its own policy. Every npm invocation that talks to the registry goes through here, so the job's budget
// test can count it.
//
// A read that times out has changed nothing, so it fails and the step fails with it. A write that times out has an
// unknown outcome - npm may have published or moved the tag and then hung - so it is never repeated blindly. With
// --verify-tag the script re-reads the tag afterwards and answers with what actually happened, which is what a retry
// would have had to work out anyway.
//
// Usage: node scripts/npm-bounded.mjs --seconds 45 -- npm view resuxjs dist-tags.latest
//        node scripts/npm-bounded.mjs --seconds 60 --verify-tag latest --verify-name resuxjs --verify-version 1.15.3 \
//          -- npm dist-tag add resuxjs@1.15.3 latest --ignore-scripts
//
// Exit codes: the command's own status; 124 when it was killed for time; 1 when a timed-out write was re-read and had
// not landed; 0 when a timed-out write was re-read and had landed.

import { spawn } from "node:child_process";

function parseArgs(argv) {
  const options = { command: [], seconds: undefined, verifyTag: undefined, verifyName: undefined, verifyVersion: undefined };
  let index = 0;
  for (; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      options.command = argv.slice(index + 1);
      break;
    }
    const value = argv[index + 1];
    if (arg === "--seconds") {
      options.seconds = Number(value);
      index += 1;
    } else if (arg === "--verify-tag") {
      options.verifyTag = value;
      index += 1;
    } else if (arg === "--verify-name") {
      options.verifyName = value;
      index += 1;
    } else if (arg === "--verify-version") {
      options.verifyVersion = value;
      index += 1;
    }
  }
  return options;
}

function run(command, seconds) {
  return new Promise((resolve) => {
    // detached puts the command in its own process group, so a timeout kills the whole group: a shell wrapper's child
    // (npm's own node process) is what actually holds the connection open, and killing only the wrapper leaves it.
    const child = spawn(command[0], command.slice(1), { stdio: ["ignore", "pipe", "pipe"], detached: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const signalGroup = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {
        try {
          child.kill(signal);
        } catch {
          // Already gone.
        }
      }
    };
    const kill = setTimeout(() => {
      timedOut = true;
      signalGroup("SIGTERM");
      // A process that ignores SIGTERM is killed outright rather than left to hold the step open.
      setTimeout(() => signalGroup("SIGKILL"), 10_000).unref();
    }, seconds * 1000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
      process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      process.stderr.write(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(kill);
      resolve({ status: 1, stdout, stderr, timedOut: false, error });
    });
    // `exit`, not `close`: close waits for the stdio pipes, which a grandchild can hold open after the command itself
    // is gone.
    child.on("exit", (status) => {
      clearTimeout(kill);
      resolve({ status: status ?? 1, stdout, stderr, timedOut });
    });
  });
}

const options = parseArgs(process.argv.slice(2));
if (!options.command.length || !Number.isFinite(options.seconds) || options.seconds <= 0) {
  console.error("[npm-bounded] --seconds <positive number> -- <command...> is required.");
  process.exit(2);
}

const printable = options.command.join(" ");
const result = await run(options.command, options.seconds);
if (!result.timedOut) {
  process.exit(result.status);
}

const isWrite = /(^|\s)(publish|dist-tag)(\s|$)/.test(printable);
if (!isWrite) {
  console.error(`[npm-bounded] \`${printable}\` timed out after ${options.seconds}s; a read that times out changed nothing, so the step fails here.`);
  process.exit(124);
}

console.error(`[npm-bounded] \`${printable}\` timed out after ${options.seconds}s; its outcome is unknown, so it is not repeated.`);

if (!options.verifyTag || !options.verifyName || !options.verifyVersion) {
  console.error(`[npm-bounded] re-read the registry before doing anything else: a timed-out write may have landed.`);
  process.exit(124);
}

const verify = await run(
  ["npm", "view", options.verifyName, `dist-tags.${options.verifyTag}`, "--fetch-timeout=20000", "--fetch-retries=1"],
  45,
);
const landed = verify.stdout.trim() === options.verifyVersion;
if (landed) {
  console.error(`[npm-bounded] the timed-out write did land: ${options.verifyName} ${options.verifyTag} now points at ${options.verifyVersion}.`);
  process.exit(0);
}
console.error(
  `[npm-bounded] the timed-out write did not land: ${options.verifyName} ${options.verifyTag} does not point at ${options.verifyVersion}. ` +
    `The tag is left where it is, and a retry re-reads the registry before writing again.`,
);
process.exit(1);
