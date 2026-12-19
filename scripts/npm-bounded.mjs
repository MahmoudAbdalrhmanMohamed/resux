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
import { readdirSync, readFileSync } from "node:fs";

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

function groupAlive(pid) {
  // A zombie is not a live process: it holds a slot in the process group until its new parent reaps it, and on a
  // container whose PID 1 does not reap promptly that can be never. Scanning /proc for the group's members and
  // ignoring state Z is what tells "the command is gone" from "the command is still running".
  if (process.platform === "linux") {
    const members = (() => {
      try {
        return readdirSync("/proc");
      } catch {
        return [];
      }
    })();
    if (members.length > 0) {
      for (const entry of members) {
        if (!/^\d+$/.test(entry)) continue;
        let stat;
        try {
          stat = readFileSync(`/proc/${entry}/stat`, "utf8");
        } catch {
          continue;
        }
        const close = stat.lastIndexOf(")");
        if (close < 0) continue;
        // After the command name: state, ppid, pgrp.
        const fields = stat.slice(close + 2).split(" ");
        const state = fields[0];
        const pgrp = Number(fields[2]);
        if (pgrp === pid && state !== "Z") {
          return true;
        }
      }
      return false;
    }
  }
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits for the command's whole process group to be gone, killing it again if it is still there after the grace. */
async function waitForGroupGone(pid, graceMs = 12_000) {
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!groupAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone between the check and the kill.
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
  return !groupAlive(pid);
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
      // A process that ignores SIGTERM is killed outright rather than left to hold the step open. The timer is not
      // unref'd: it has to fire even when the direct child has already exited, which is exactly the case that leaked -
      // npm's own child survives its parent and keeps the group alive.
      setTimeout(() => signalGroup("SIGKILL"), 10_000);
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
    // is gone. On a timeout the group is what has to be gone before this returns, so a resistant grandchild cannot
    // outlive the step.
    child.on("exit", async (status) => {
      clearTimeout(kill);
      if (timedOut) {
        await waitForGroupGone(child.pid);
      }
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
const readValue = verify.stdout.trim();
if (readValue === options.verifyVersion) {
  console.error(`[npm-bounded] the timed-out write did land: ${options.verifyName} ${options.verifyTag} now points at ${options.verifyVersion}.`);
  process.exit(0);
}
// A re-read that did not answer is not evidence that the write did not land. Exit 2 for unknown, so the caller fails
// without deciding, and the next run re-reads the registry before it writes anything.
if (verify.timedOut || verify.status !== 0 || readValue === "") {
  console.error(
    `[npm-bounded] the re-read after the timed-out write could not be read (status ${verify.timedOut ? "timeout" : verify.status}, ` +
      `value "${readValue}"). The write's outcome is unknown, not a failure: the tag is left alone and the next run re-reads.`,
  );
  process.exit(2);
}
console.error(
  `[npm-bounded] the timed-out write did not land: ${options.verifyName} ${options.verifyTag} points at ${readValue}, not ${options.verifyVersion}. ` +
    `The tag is left where it is, and a retry re-reads the registry before writing again.`,
);
process.exit(1);
