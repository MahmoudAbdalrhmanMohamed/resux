import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ResuxCliError, startServer } from "../src/cli.ts";

// A port someone names is a decision. `--port 40501` has to mean 40501: a container's port mapping, a script, a test and
// a browser tab already open on that address all depend on the pin holding. Binding the next free port instead and
// printing a note leaves every one of them talking to nothing, which is exactly how a green main went red once already.
// The default port is different: nobody named it, so walking forward from it is the point.

const repoRoot = path.resolve(import.meta.dirname, "..");
const createBin = path.join(repoRoot, "dist", "create.js");
const cliBin = path.join(repoRoot, "dist", "bin.js");

let tempRoot = "";

beforeAll(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "resux-port-pin-"));
});

afterAll(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

function occupy(port: number): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

function release(server: net.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function listenOn(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      server.close(() => resolve(address.port));
    });
  });
}

/** A port with its neighbour free too, so the fallback case has somewhere to walk to. */
async function freePortPair(): Promise<number> {
  for (;;) {
    const port = await listenOn(0);
    let first: net.Server | null = null;
    let neighbour: net.Server | null = null;
    // Both ports are held at once, by the same bind the product uses, instead of proving the neighbour by listening
    // and closing it. On Windows a port inside a range reserved by Hyper-V or WSL answers EACCES at bind time, and a
    // listener that already closed is not evidence the next bind will be allowed - which is how this case failed on
    // windows-latest with EACCES on a port its own probe had called free. EACCES counts exactly like "taken".
    try {
      first = await occupy(port);
      neighbour = await occupy(port + 1);
    } catch {
      if (first) await release(first);
      if (neighbour) await release(neighbour);
      continue;
    }
    await release(first);
    await release(neighbour);
    return port;
  }
}

function serve(port: number, portExplicit?: boolean) {
  return startServer({
    appRoot: tempRoot,
    outDir: path.join(tempRoot, ".resux"),
    port,
    portExplicit,
    host: "127.0.0.1",
    open: false,
    https: false,
    dev: true,
    buildOptions: {} as Parameters<typeof startServer>[0]["buildOptions"],
    securityHeaders: false,
  });
}

describe("a port the caller named", () => {
  it("binds that port and nothing else", async () => {
    const port = await listenOn(0);
    const server = await serve(port, true);
    try {
      expect((server.address() as AddressInfo).port).toBe(port);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("fails naming the port when it is taken, instead of moving to the next one", async () => {
    const port = await freePortPair();
    const blocker = await occupy(port);
    try {
      await expect(serve(port, true)).rejects.toThrow(
        new RegExp(`Port ${port} is already in use`),
      );
      await expect(serve(port, true)).rejects.toBeInstanceOf(ResuxCliError);
    } finally {
      await release(blocker);
    }
  });
});

describe("the default port", () => {
  it("walks to the next free port when it is taken", async () => {
    const port = await freePortPair();
    const blocker = await occupy(port);
    const server = await serve(port);
    try {
      expect((server.address() as AddressInfo).port).toBe(port + 1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await release(blocker);
    }
  });
});

describe("the default port when the platform refuses the bind", () => {
  // A port inside a Windows reserved range, and a privileged port off Unix root, answer EACCES rather than
  // EADDRINUSE. The walk treated that as a failure to report, so `resux dev` could not start at all while a
  // reservation covered the default port - the machine had free ports above it and was told no.
  const canProduceEacces = process.platform !== "win32" && (process.getuid?.() ?? 0) !== 0;

  it.skipIf(!canProduceEacces)("walks past a port it is not allowed to bind", async () => {
    // The premise first: if 1023 can be bound here, this case measures nothing and has to say so.
    const refused = await listenOn(1023).then(() => false, (error) => (error as NodeJS.ErrnoException).code === "EACCES");
    expect(refused).toBe(true);
    const server = await serve(1023);
    try {
      expect((server.address() as AddressInfo).port).toBeGreaterThan(1023);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("the default port at the top of the range", () => {
  it("stops at 65535 with the message it exists to give, instead of asking for 65536", async () => {
    // 65535 is the last port a socket can take. The walk used to add one to it, net threw ERR_SOCKET_BAD_PORT, and
    // that was rethrown - so "No available port found from ...", the reason the walk gives up, could never be reached.
    const blocker = await occupy(65535);
    try {
      const error = await serve(65535).then(() => null, (thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(ResuxCliError);
      expect((error as Error).message).toMatch(/No available port found from 65535 to 65535/);
      expect((error as NodeJS.ErrnoException).code).toBeUndefined();
    } finally {
      await release(blocker);
    }
  });

  it("names the range it accepts when the port asked for is not one", async () => {
    const error = await serve(70000).then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ResuxCliError);
    expect((error as Error).message).toMatch(/outside the range 1-65535/);
  });
});

describe("resux dev with an explicit port", () => {
  it("exits non-zero and names the taken port", async () => {
    const scaffoldRoot = await mkdtemp(path.join(os.tmpdir(), "resux-port-pin-app-"));
    try {
      const create = spawnSync(
        process.execPath,
        [createBin, "app", "--template", "minimal", "--yes", "--no-install"],
        { cwd: scaffoldRoot, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
      );
      expect(create.status, `${create.stdout}\n${create.stderr}`).toBe(0);
      const appRoot = path.join(scaffoldRoot, "app");
      // The app resolves this checkout's dependencies through links rather than a second install, the way the dev
      // recovery tests do it.
      const repoModules = path.join(repoRoot, "node_modules");
      const appModules = path.join(appRoot, "node_modules");
      await mkdir(appModules, { recursive: true });
      for (const entry of await readdir(repoModules)) {
        if (entry === "resuxjs") {
          continue;
        }
        await symlink(path.join(repoModules, entry), path.join(appModules, entry), "junction");
      }
      await symlink(repoRoot, path.join(appModules, "resuxjs"), "junction");

      const port = await freePortPair();
      const blocker = await occupy(port);
      let result: ReturnType<typeof spawnSync>;
      try {
        // --host pins the same address the blocker holds. Without it the server binds every interface, and on Windows a
        // 127.0.0.1 listener and an all-interfaces one can share a port number, so the port would look free.
        result = spawnSync(process.execPath, [cliBin, "dev", ".", "--host", "127.0.0.1", "--port", String(port)], {
          cwd: appRoot,
          encoding: "utf8",
          timeout: 90_000,
          env: {
            ...process.env,
            NODE_ENV: "development",
            RESUX_HALAL_REPORT_SIGNING_SECRET: "resux-port-pin-secret-0123456789abcdef",
          },
        });
      } finally {
        await release(blocker);
      }
      expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toContain(`Port ${port} is already in use`);
    } finally {
      await rm(scaffoldRoot, { recursive: true, force: true });
    }
  }, 240_000);
});
