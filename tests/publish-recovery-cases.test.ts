// The states a release can start from, exercised against a mock registry instead of a real publish.
//
// Each case is a shape the publish job has actually met or could meet, and the two scripts that decide what happens
// next run exactly as the workflow runs them: guard-release-dist-tag.mjs decides whether the release tag may move, and
// pick-published-tag.mjs decides which tag a verify step should look at. Nothing here talks to npm.

import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const scriptsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const guardPath = path.join(scriptsDir, "guard-release-dist-tag.mjs");
const pickPath = path.join(scriptsDir, "pick-published-tag.mjs");

const FRAMEWORK = "resuxjs";
const CREATE = "create-resuxjs";
const VERSION = "1.15.3";

interface RegistryState {
  tags: Record<string, Record<string, string>>;
  tarballs: Record<string, Record<string, number>>;
  // How many dist-tag reads a package answers without the new tag, for a registry still replicating it.
  tagLagReads: Record<string, number>;
  reads: Record<string, number>;
}

const servers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    await server?.close();
  }
});

function startRegistry(overrides: Partial<RegistryState> = {}) {
  const state: RegistryState = {
    tags: {
      [FRAMEWORK]: { latest: "1.15.2", next: "1.14.0" },
      [CREATE]: { latest: "1.15.2", next: "1.14.0" },
    },
    tarballs: { [FRAMEWORK]: {}, [CREATE]: {} },
    tagLagReads: {},
    reads: {},
    ...overrides,
  };

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");

    const tagMatch = /^\/-\/package\/([^/]+)\/dist-tags$/.exec(url.pathname);
    if (tagMatch) {
      const name = decodeURIComponent(tagMatch[1] ?? "");
      state.reads[name] = (state.reads[name] ?? 0) + 1;
      const lag = state.tagLagReads[name] ?? 0;
      const body = state.reads[name] <= lag ? { latest: "1.15.2" } : (state.tags[name] ?? {});
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
      return;
    }

    const tarballMatch = /^\/([^/]+)\/-\/([^/]+)-([^/]+)\.tgz$/.exec(url.pathname);
    if (tarballMatch) {
      const name = decodeURIComponent(tarballMatch[1] ?? "");
      const version = decodeURIComponent(tarballMatch[3] ?? "");
      const status = state.tarballs[name]?.[version] ?? 404;
      if (status === 0) {
        // A registry that drops the connection: the guard has to refuse rather than read it as serving.
        request.socket.destroy();
        return;
      }
      response.writeHead(status, { "content-type": "application/octet-stream" });
      response.end(status === 200 ? "tarball" : "");
      return;
    }

    response.writeHead(404);
    response.end();
  });

  return new Promise<{ registry: string; state: RegistryState }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      servers.push({ close: () => new Promise((done) => server.close(() => done())) });
      resolve({ registry: `http://127.0.0.1:${address.port}`, state });
    });
  });
}

// The mock registry runs in this process, so the child has to run asynchronously: a synchronous spawn would block the
// event loop the server needs to answer on, and every case would deadlock rather than pass or fail.
// A registry that accepts the connection and never answers. This is the shape that hung the verify steps: the attempt
// budget bounded the sleeps but not the requests, so a stalled registry held the job open until its timeout.
function startHungRegistry() {
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer(() => {
    // Deliberately never responds.
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return new Promise<{ registry: string }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      servers.push({
        close: () =>
          new Promise((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
      resolve({ registry: `http://127.0.0.1:${address.port}` });
    });
  });
}

function run(script: string, args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function runGuard(registry: string, current: string, createCurrent: string, requestTimeoutMs = 500) {
  return run(guardPath, [
    "--request-timeout-ms", String(requestTimeoutMs),
    "--tag", "latest",
    "--version", VERSION,
    "--name", FRAMEWORK,
    "--current", current,
    "--create-name", CREATE,
    "--create-current", createCurrent,
    "--registry", registry,
  ]);
}

function runPick(registry: string, name: string, attempts = 3, delayMs = 50, requestTimeoutMs = 500) {
  return run(pickPath, [
    "--request-timeout-ms", String(requestTimeoutMs),
    "--name", name,
    "--version", VERSION,
    "--tag", "latest",
    "--registry", registry,
    "--attempts", String(attempts),
    "--delay-ms", String(delayMs),
  ]);
}

describe("the states a release can start from", () => {
  it("refuses while nothing for the version is published, which is a fresh release", async () => {
    const { registry } = await startRegistry();
    const result = await runGuard(registry, "1.15.2", "1.15.2");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("answered HTTP 404");
  });

  it("refuses when only the framework published, the shape 1.15.2 failed into", async () => {
    const { registry, state } = await startRegistry();
    state.tarballs[FRAMEWORK][VERSION] = 200;
    state.tags[FRAMEWORK][`staging-${VERSION}`] = VERSION;
    const result = await runGuard(registry, "1.15.2", "1.15.2");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(CREATE);
  });

  it("refuses when only the create package published, the mirror image of that failure", async () => {
    const { registry, state } = await startRegistry();
    state.tarballs[CREATE][VERSION] = 200;
    state.tags[CREATE][`staging-${VERSION}`] = VERSION;
    const result = await runGuard(registry, "1.15.2", "1.15.2");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(FRAMEWORK);
  });

  it("moves when both published under staging and the run died before the move", async () => {
    const { registry, state } = await startRegistry();
    for (const name of [FRAMEWORK, CREATE]) {
      state.tarballs[name][VERSION] = 200;
      state.tags[name][`staging-${VERSION}`] = VERSION;
    }
    const result = await runGuard(registry, "1.15.2", "1.15.2");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("may move");
  });

  it("refuses to lower latest for an older release whose tarballs serve", async () => {
    const { registry, state } = await startRegistry({
      tags: { [FRAMEWORK]: { latest: "1.16.0" }, [CREATE]: { latest: "1.16.0" } },
    });
    for (const name of [FRAMEWORK, CREATE]) {
      state.tarballs[name][VERSION] = 200;
    }
    const result = await runGuard(registry, "1.16.0", "1.16.0");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("newer than");
  });

  it("refuses a tarball the registry drops the connection on rather than reading it as serving", async () => {
    const { registry, state } = await startRegistry();
    state.tarballs[FRAMEWORK][VERSION] = 0;
    state.tarballs[CREATE][VERSION] = 200;
    const result = await runGuard(registry, "1.15.2", "1.15.2");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unreachable");
  });
});

describe("the tag a verify step looks at", () => {
  it("names the staging tag a retry finds", async () => {
    const { registry, state } = await startRegistry();
    state.tags[FRAMEWORK][`staging-${VERSION}`] = VERSION;
    const result = await runPick(registry, FRAMEWORK);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(`staging-${VERSION}`);
  });

  it("names the release tag for a version published before staging tags existed", async () => {
    const { registry, state } = await startRegistry();
    state.tags[FRAMEWORK].latest = VERSION;
    const result = await runPick(registry, FRAMEWORK);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("latest");
  });

  it("keeps asking while the registry is still replicating the tag, then names it", async () => {
    const { registry, state } = await startRegistry();
    state.tags[FRAMEWORK][`staging-${VERSION}`] = VERSION;
    state.tagLagReads[FRAMEWORK] = 2;
    const result = await runPick(registry, FRAMEWORK, 5, 50);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(`staging-${VERSION}`);
    expect(state.reads[FRAMEWORK]).toBeGreaterThan(2);
  });

  it("gives up on a registry that accepts and never answers, instead of hanging", async () => {
    const { registry } = await startHungRegistry();
    const started = Date.now();
    const result = await runPick(registry, FRAMEWORK, 2, 100, 400);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result.status).toBe(1);
    expect(result.stdout.trim()).toBe("");
    expect(result.stderr).toContain("pick-published-tag");
  });

  it("refuses a tarball check that never answers, rather than waiting on it", async () => {
    const { registry } = await startHungRegistry();
    const started = Date.now();
    const result = await runGuard(registry, "1.15.2", "1.15.2", 400);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unreachable");
  });

  it("exits 1 rather than naming a tag when no tag points at the version", async () => {
    const { registry } = await startRegistry();
    const result = await runPick(registry, CREATE);
    expect(result.status).toBe(1);
    expect(result.stdout.trim()).toBe("");
    expect(result.stderr).toContain("none of them points at");
  });
});
