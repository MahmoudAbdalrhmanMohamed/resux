import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateDeploymentFiles } from "../dist/cli.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function createApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-docker-secret-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  return root;
}

const generateDocker = async (root: string): Promise<string> => {
  await generateDeploymentFiles(root, "docker", true);
  return readFile(path.join(root, "Dockerfile"), "utf8");
};

describe("generated Dockerfile builds with the report secret and never stores it", () => {
  it("mounts the signing secret as a BuildKit secret for the build step", async () => {
    const dockerfile = await generateDocker(await createApp());
    // Optional, not required: a plain docker build passes no secret, and it has to keep working.
    expect(dockerfile).toContain("--mount=type=secret,id=resux_halal_report_signing_secret");
    expect(dockerfile).not.toContain("required=true");
    // 2>/dev/null: the mount is optional, so a plain build has no secret file and cat would print a missing-file error.
    expect(dockerfile).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET=\"$(cat /run/secrets/resux_halal_report_signing_secret 2>/dev/null)\" npm run build");
    expect(dockerfile).toContain("# syntax=docker/dockerfile:1");
  });

  it("keeps the secret out of build args and installs from the lockfile", async () => {
    const dockerfile = await generateDocker(await createApp());
    expect(dockerfile).not.toContain("ARG RESUX_HALAL_REPORT_SIGNING_SECRET");
    expect(dockerfile).not.toContain("--build-arg");
    expect(dockerfile).toContain("RUN npm ci");
    expect(dockerfile).not.toContain("RUN npm install");
    expect(dockerfile).toContain("RUN npm prune --omit=dev");
  });
});
