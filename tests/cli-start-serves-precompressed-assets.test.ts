import { execFile } from "node:child_process";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import http from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { acceptsEncoding, precompressedStaticAsset } from "../src/cli.ts";

// `resux build` writes .br and .gz copies of the public files next to them in .output/public, which is the tree Nitro's
// own server serves, and that server answers a request that accepts brotli with the copy and Content-Encoding: br. The
// CLI's production server reads the plain files from different trees - .resux/client for /__resux/**, the app's public/
// for everything else - so before this test it sent the runtime chunk as 185,878 B where a deploy sent 50,468. The
// copies are still found through the built public tree, and this file holds that: a browser gets brotli, a client that
// asks for nothing gets the file, and a ranged request is never answered with a slice of an encoded body.

const execFileAsync = promisify(execFile);
const binFile = path.resolve(__dirname, "../dist/bin.js");

// npm is resolved to an absolute path rather than left to PATH, the way scripts/test-templates.mjs does it: on Windows
// a bare "npm" is npm.cmd, which execFile cannot spawn, and the job failed with `spawn npm ENOENT` for exactly that.
const { resolveNpmCommand } = (await import("../scripts/lib/resolve-npm.mjs")) as {
  resolveNpmCommand: () => { command: string; args: string[] };
};
const npm = resolveNpmCommand();

// Distinctive stubs, written over whatever the build compressed, so an assertion about the body says which file was
// served rather than what zlib happens to produce.
const BROTLI_CSS = "css-brotli-stub";
const GZIP_CSS = "css-gzip-stub";
const BROTLI_RUNTIME = "runtime-brotli-stub";

type Response = {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
};

function request(port: number, pathname: string, headers: Record<string, string> = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathname, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

describe("choosing a precompressed copy", () => {
  it("takes brotli before gzip, and only what the client asked for", () => {
    expect(acceptsEncoding("gzip, deflate, br", "br")).toBe(true);
    expect(acceptsEncoding("gzip, deflate", "br")).toBe(false);
    expect(acceptsEncoding("gzip, deflate", "gzip")).toBe(true);
    expect(acceptsEncoding(undefined, "br")).toBe(false);
    expect(acceptsEncoding("", "br")).toBe(false);
  });

  it("refuses an encoding the client gave a quality of zero, and reads the one it gave above zero", () => {
    expect(acceptsEncoding("br;q=0", "br")).toBe(false);
    expect(acceptsEncoding("br;q=0, gzip;q=1", "gzip")).toBe(true);
    expect(acceptsEncoding("br;q=0.5", "br")).toBe(true);
    expect(acceptsEncoding("br; q=0.000", "br")).toBe(false);
    expect(acceptsEncoding("*", "br")).toBe(true);
    expect(acceptsEncoding("*;q=0, gzip", "br")).toBe(false);
  });

  it("lets the wildcard speak only for encodings the header does not name", () => {
    // RFC 9110 12.5.3: `*` matches the encodings that are not named. "Not brotli, anything else" must not be handed
    // brotli, which is a body that client cannot decode.
    expect(acceptsEncoding("br;q=0, *", "br")).toBe(false);
    expect(acceptsEncoding("br;q=0, *", "gzip")).toBe(true);
    expect(acceptsEncoding("*, br;q=0", "br")).toBe(false);
    expect(acceptsEncoding("*, br;q=0", "gzip")).toBe(true);
  });

  it("takes the highest quality the client offers rather than always brotli", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-precompressed-quality-"));
    try {
      await mkdir(path.join(root, "public"), { recursive: true });
      await writeFile(path.join(root, "public", "a.css"), "a{}", "utf8");
      await writeFile(path.join(root, "public", "a.css.br"), "brotli", "utf8");
      await writeFile(path.join(root, "public", "a.css.gz"), "gzip", "utf8");

      const preferGzip = await precompressedStaticAsset(path.join(root, "public"), "/a.css", "gzip;q=1, br;q=0.5", undefined);
      expect(preferGzip?.encoding).toBe("gzip");
      const preferBrotli = await precompressedStaticAsset(path.join(root, "public"), "/a.css", "br;q=1, gzip;q=0.5", undefined);
      expect(preferBrotli?.encoding).toBe("br");
      // A tie goes to brotli, the smaller copy.
      const tie = await precompressedStaticAsset(path.join(root, "public"), "/a.css", "br;q=0.5, gzip;q=0.5", undefined);
      expect(tie?.encoding).toBe("br");
      // And a client that refuses both gets nothing, so the plain file is served.
      const refused = await precompressedStaticAsset(path.join(root, "public"), "/a.css", "br;q=0, gzip;q=0", undefined);
      expect(refused).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("answers a ranged request with nothing, and stays inside the built public tree", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-precompressed-unit-"));
    try {
      await mkdir(path.join(root, "public"), { recursive: true });
      await writeFile(path.join(root, "public", "a.css"), "a{}", "utf8");
      await writeFile(path.join(root, "public", "a.css.br"), "brotli", "utf8");
      await writeFile(path.join(root, "secret.txt.br"), "outside", "utf8");

      expect(await precompressedStaticAsset(path.join(root, "public"), "/a.css", "br", undefined)).toEqual({
        file: path.join(root, "public", "a.css.br"),
        encoding: "br",
      });
      expect(await precompressedStaticAsset(path.join(root, "public"), "/a.css", "br", "bytes=0-3")).toBeNull();
      expect(await precompressedStaticAsset(path.join(root, "public"), "/a.css", "gzip", undefined)).toBeNull();
      expect(await precompressedStaticAsset(path.join(root, "public"), "/../secret.txt", "br", undefined)).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("resux start serves the precompressed copies the build wrote", () => {
  let projectRoot = "";
  let server: ChildProcessWithoutNullStreams | undefined;
  let port = 0;
  let plainRuntime = "";

  beforeAll(async () => {
    const frameworkRoot = path.resolve(__dirname, "..");
    projectRoot = await mkdtemp(path.join(os.tmpdir(), "resux-start-precompressed-"));
    await mkdir(path.join(projectRoot, "pages"), { recursive: true });
    await mkdir(path.join(projectRoot, "layouts"), { recursive: true });
    await mkdir(path.join(projectRoot, "public"), { recursive: true });
    await writeFile(path.join(projectRoot, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
    await writeFile(path.join(projectRoot, "layouts", "default.vue"), "<template><div><slot /></div></template>\n", "utf8");
    await writeFile(path.join(projectRoot, "resux.config.ts"), "export default defineResuxConfig({})\n", "utf8");
    await writeFile(path.join(projectRoot, "public", "styles.css"), `body { color: #123456; }\n${"/* pad */\n".repeat(200)}`, "utf8");

    // The framework is installed the way an app installs it: a hand-made symlink to the checkout is refused by the
    // build, which bundles the whole tree instead of importing it and runs out of memory doing so.
    const packDestination = await mkdtemp(path.join(os.tmpdir(), "resux-start-tarball-"));
    const packed = await execFileAsync(
      npm.command,
      [...npm.args, "pack", "--silent", "--pack-destination", packDestination],
      { cwd: frameworkRoot, timeout: 180_000 },
    );
    const tarball = path.join(packDestination, packed.stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? "");
    await writeFile(
      path.join(projectRoot, "package.json"),
      `${JSON.stringify({ name: "start-precompressed-test", private: true, type: "module", dependencies: { resuxjs: `file:${tarball}` } }, null, 2)}\n`,
      "utf8",
    );
    await execFileAsync(
      npm.command,
      [...npm.args, "install", "--no-audit", "--no-fund", "--package-lock=false", "--legacy-peer-deps"],
      { cwd: projectRoot, timeout: 300_000 },
    );
    await execFileAsync(process.execPath, [binFile, "prepare", projectRoot], { timeout: 120_000 });
    await execFileAsync(process.execPath, [binFile, "build", projectRoot], { timeout: 240_000 });
    await rm(packDestination, { recursive: true, force: true });

    const builtPublic = path.join(projectRoot, ".output", "public");
    await writeFile(path.join(builtPublic, "styles.css.br"), BROTLI_CSS, "utf8");
    await writeFile(path.join(builtPublic, "styles.css.gz"), GZIP_CSS, "utf8");
    await writeFile(path.join(builtPublic, "__resux", "runtime-client.mjs.br"), BROTLI_RUNTIME, "utf8");
    plainRuntime = await readFile(path.join(projectRoot, ".resux", "client", "runtime-client.mjs"), "utf8");

    server = spawn(process.execPath, [binFile, "start", projectRoot], {
      // The CLI walks up from the port it is given, and the banner names the one it bound, which is what is parsed below.
      env: { ...process.env, PORT: String(41_000 + Math.floor(Math.random() * 4_000)) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    port = await new Promise<number>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error(`resux start did not report a port:\n${output}`)), 90_000);
      const onData = (chunk: Buffer) => {
        output += chunk.toString("utf8");
        const match = /server running at https?:\/\/[^:]+:(\d+)/.exec(output);
        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      };
      server?.stdout.on("data", onData);
      server?.stderr.on("data", onData);
      server?.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`resux start exited with ${code}:\n${output}`));
      });
    });
  }, 600_000);

  afterAll(async () => {
    server?.kill("SIGKILL");
    if (projectRoot) {
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it("answers a public file with the brotli copy, the original content type and vary", async () => {
    const response = await request(port, "/styles.css", { "accept-encoding": "gzip, deflate, br" });
    expect(response.status).toBe(200);
    expect(response.headers["content-encoding"]).toBe("br");
    expect(response.headers["content-type"]).toBe("text/css; charset=utf-8");
    expect(response.headers.vary).toBe("Accept-Encoding");
    expect(response.body).toBe(BROTLI_CSS);
  });

  it("falls to the gzip copy when brotli is not offered", async () => {
    const response = await request(port, "/styles.css", { "accept-encoding": "gzip, deflate" });
    expect(response.headers["content-encoding"]).toBe("gzip");
    expect(response.body).toBe(GZIP_CSS);
  });

  it("serves the file itself to a client that accepts no encoding", async () => {
    const response = await request(port, "/styles.css", { "accept-encoding": "identity" });
    expect(response.headers["content-encoding"]).toBeUndefined();
    expect(response.headers.vary).toBe("Accept-Encoding");
    expect(response.body.startsWith("body { color: #123456; }")).toBe(true);
  });

  it("serves the file itself when the client refuses brotli with q=0", async () => {
    const response = await request(port, "/styles.css", { "accept-encoding": "br;q=0, gzip;q=0" });
    expect(response.headers["content-encoding"]).toBeUndefined();
    expect(response.body.startsWith("body { color: #123456; }")).toBe(true);
  });

  it("never answers a ranged request with a slice of an encoded body", async () => {
    const response = await request(port, "/styles.css", { "accept-encoding": "br", range: "bytes=0-3" });
    // The CLI serves whole files, so a ranged request is a 200 with the identity bytes - never a 206, and never a slice
    // of an encoded body. The status is asserted so a change that starts answering 206 through this path is caught here.
    expect(response.status).toBe(200);
    expect(response.headers["content-encoding"]).toBeUndefined();
    expect(response.headers["content-range"]).toBeUndefined();
    expect(response.body.startsWith("body")).toBe(true);
  });

  it("does the same for a runtime asset under /__resux/", async () => {
    const compressed = await request(port, "/__resux/runtime-client.mjs", { "accept-encoding": "br" });
    expect(compressed.headers["content-encoding"]).toBe("br");
    expect(compressed.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(compressed.body).toBe(BROTLI_RUNTIME);

    const plain = await request(port, "/__resux/runtime-client.mjs", { "accept-encoding": "identity" });
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.headers.vary).toBe("Accept-Encoding");
    expect(plain.body).toBe(plainRuntime);
  });
});
