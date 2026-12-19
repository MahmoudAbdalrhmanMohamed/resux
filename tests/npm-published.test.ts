// Whether a version is on the registry, asked of the registry document rather than of `npm view`.
//
// The publish job used `npm view` and read every non-zero exit as "not published". npm exits non-zero for a version
// that is not there and for a token that is not allowed, so a 401 would have published over a version that exists.
// Only the registry's own not-found document counts as absent; everything else is unknown and fails the step.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { classify, documentUrl } from "../scripts/npm-published.mjs";

const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "npm-published.mjs");
const servers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()?.close();
  }
});

function startRegistry(status: number, body: string) {
  const server = createServer((_request: IncomingMessage, response: ServerResponse) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body);
  });
  return new Promise<string>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      servers.push({ close: () => new Promise((done) => server.close(() => done())) });
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function runProbe(registry: string, args: string[]) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, "--registry", registry, "--attempts", "1", "--delay-ms", "10", ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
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

describe("the registry document answers the question", () => {
  it("builds a document URL for a plain and a scoped name", () => {
    expect(documentUrl("https://registry.npmjs.org", "resuxjs", "1.15.3")).toBe("https://registry.npmjs.org/resuxjs/1.15.3");
    expect(documentUrl("https://registry.npmjs.org", "@scope/pkg")).toBe("https://registry.npmjs.org/@scope%2Fpkg");
  });

  it("reads a 200 that names the version as published", () => {
    expect(classify({ status: 200, body: JSON.stringify({ version: "1.15.3" }), version: "1.15.3" }).state).toBe("published");
  });

  it("reads the registry's version-not-found string as absent when it names the version asked for", () => {
    // Observed: GET https://registry.npmjs.org/resuxjs/999.999.999 answers 404 with the JSON string
    // "version not found: 999.999.999".
    expect(classify({ status: 404, body: JSON.stringify("version not found: 1.15.3"), version: "1.15.3" }).state).toBe("absent");
  });

  it("reads the registry's missing-package object as absent", () => {
    // Observed: GET https://registry.npmjs.org/<a package that is not there> answers 404 {"error":"Not found"}.
    expect(classify({ status: 404, body: JSON.stringify({ error: "Not found" }) }).state).toBe("absent");
  });

  it("refuses a 404 that names a different version, and any 404 that is not the registry's own document", () => {
    expect(classify({ status: 404, body: JSON.stringify("version not found: 1.15.2"), version: "1.15.3" }).state).toBe("unknown");
    expect(classify({ status: 404, body: "<html>Not Found</html>", version: "1.15.3" }).state).toBe("unknown");
    expect(classify({ status: 404, body: JSON.stringify({ error: "blocked" }), version: "1.15.3" }).state).toBe("unknown");
    expect(classify({ status: 404, body: JSON.stringify("version not found: 1.15.3") }).state).toBe("unknown");
  });

  it("treats an auth error as unknown, never as absent", () => {
    expect(classify({ status: 401, body: JSON.stringify({ error: "unauthorized" }), version: "1.15.3" }).state).toBe("unknown");
    expect(classify({ status: 403, body: JSON.stringify({ error: "forbidden" }), version: "1.15.3" }).state).toBe("unknown");
  });

  it("treats a server error and a body it cannot read as unknown", () => {
    expect(classify({ status: 503, body: "", version: "1.15.3" }).state).toBe("unknown");
    expect(classify({ status: 200, body: "not json", version: "1.15.3" }).state).toBe("unknown");
    expect(classify({ status: 200, body: JSON.stringify({ version: "1.15.2" }), version: "1.15.3" }).state).toBe("unknown");
  });
});

describe("the command the publish job runs", () => {
  it("exits 0 when the installed version is on the registry", async () => {
    const registry = await startRegistry(200, JSON.stringify({ name: "resuxjs", version: "1.15.3" }));
    const result = await runProbe(registry, ["--name", "resuxjs", "--version", "1.15.3"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("published");
  });

  it("exits 1 for a version the package does not have, in the shape the registry actually answers", async () => {
    const registry = await startRegistry(404, JSON.stringify("version not found: 1.15.3"));
    const result = await runProbe(registry, ["--name", "resuxjs", "--version", "1.15.3"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("absent");
  });

  it("exits 1 for a package that is not there, in the shape the registry actually answers", async () => {
    const registry = await startRegistry(404, JSON.stringify({ error: "Not found" }));
    const result = await runProbe(registry, ["--name", "create-resuxjs"]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("absent");
  });

  it("exits 2 when the 404 names a different version than the one asked for", async () => {
    const registry = await startRegistry(404, JSON.stringify("version not found: 1.15.2"));
    const result = await runProbe(registry, ["--name", "resuxjs", "--version", "1.15.3"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Not treated as absent");
  });

  it("exits 2, not 1, when the registry refuses the question with 401", async () => {
    const registry = await startRegistry(401, JSON.stringify({ error: "unauthorized" }));
    const result = await runProbe(registry, ["--name", "resuxjs", "--version", "1.15.3"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Not treated as absent");
  });

  it("exits 2 when the registry cannot be reached at all", async () => {
    const result = await runProbe("http://127.0.0.1:9", ["--name", "resuxjs", "--version", "1.15.3"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Not treated as absent");
  });
});
