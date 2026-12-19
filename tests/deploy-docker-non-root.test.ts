import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateDeploymentFiles, runResuxCli } from "../src/cli.ts";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function createApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-docker-non-root-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  return root;
}

/**
 * A Windows checkout writes the template files with CRLF while the generator emits LF, so every comparison in this file
 * happens on LF-normalized text. Without that the portability job fails on a line ending the generator never produces.
 */
const readNormalized = async (file: string | URL): Promise<string> =>
  (await readFile(file, "utf8")).replace(/\r\n/g, "\n");

const generateDocker = async (): Promise<string> => {
  const root = await createApp();
  await generateDeploymentFiles(root, "docker", true);
  return readNormalized(path.join(root, "Dockerfile"));
};

describe("the docker preset runs the container as the node user", () => {
  it("hands the runtime stage to node and gives it files it owns", async () => {
    const dockerfile = await generateDocker();
    expect(dockerfile).toContain("COPY --from=build --chown=node:node /app /app");
    // COPY does not chown the destination directory itself, and WORKDIR made it root-owned, so the app root needs its
    // own chown or the framework's writes into it fail with EACCES.
    expect(dockerfile).toContain("RUN chown node:node /app");
    expect(dockerfile).not.toContain("USER root");
    // Only the last stage runs, so that is where the user has to be set.
    const runtimeStage = dockerfile.slice(dockerfile.lastIndexOf("FROM "));
    expect(runtimeStage).toContain("\nUSER node\n");
  });

  it("documents both secret cases in the generated docker guide", async () => {
    const root = await createApp();
    await generateDeploymentFiles(root, "docker", true);
    const dockerfile = await readNormalized(path.join(root, "Dockerfile"));
    const guide = await readNormalized(path.join(root, "DEPLOYMENT.md"));

    // The guide opens with a build that passes no secret, so the mount has to stay optional. Making it required again
    // breaks that first command, which is how a plain build started demanding a secret it never needed.
    expect(guide).toContain("docker build -t resux-app .");
    expect(dockerfile).not.toContain("required=true");

    // The guide's secret commands name the id the Dockerfile actually mounts, and the run command carries it too.
    const mount = /--mount=type=secret,id=([A-Za-z0-9_]+)/.exec(dockerfile)?.[1];
    expect(mount).toBeTruthy();
    expect(guide).toContain(`--secret id=${mount}`);
    expect(guide).toContain("-e RESUX_HALAL_REPORT_SIGNING_SECRET");
  });

  it("keeps a plain build quiet when the optional secret is not mounted", async () => {
    const dockerfile = await generateDocker();
    const mount = /--mount=type=secret,id=([A-Za-z0-9_]+)/.exec(dockerfile)?.[1];
    expect(mount).toBeTruthy();
    // The mount is optional, so on a plain build the file is absent and cat writes a missing-file error to stderr. That
    // line reads like a failure in a build that is working as intended, so it is discarded; the empty value is what
    // leaves the report unsigned.
    expect(dockerfile).toContain(`$(cat /run/secrets/${mount} 2>/dev/null)`);
  });

  it("installs dependencies without running their lifecycle scripts", async () => {
    const dockerfile = await generateDocker();
    // Sonar docker:S6505: a dependency's install scripts run arbitrary code inside the image build, so the install has
    // to skip them and a dependency that needs one runs it explicitly instead.
    expect(dockerfile).toContain("RUN npm ci --ignore-scripts\n");
  });

  it("gives a scaffolded app the same three deployment files the deploy command writes", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "resux-docker-scaffold-"));
    roots.push(parent);
    const scaffolded = path.join(parent, "app");
    // A real scaffold, made the way a person makes one, without installing dependencies.
    await runResuxCli(["init", scaffolded, "--no-install", "--yes"]);

    // The docker preset writes all three, so its output is what the scaffold's files are compared to.
    const generated = await createApp();
    await generateDeploymentFiles(generated, "docker", true);
    for (const name of ["DEPLOYMENT.md", "Dockerfile", ".dockerignore"]) {
      expect(await readNormalized(path.join(scaffolded, name)), `${name} is the generator's file`).toBe(
        await readNormalized(path.join(generated, name)),
      );
    }

    // One guide for every preset: a project should not have to know its host before it can read how to deploy.
    const guides: string[] = [];
    for (const preset of ["node", "docker", "nitro"] as const) {
      const app = await createApp();
      await generateDeploymentFiles(app, preset, true);
      guides.push(await readNormalized(path.join(app, "DEPLOYMENT.md")));
    }
    expect(new Set(guides).size, "every preset writes the same guide").toBe(1);
    expect(guides[0]).toBe(await readNormalized(path.join(scaffolded, "DEPLOYMENT.md")));

    // And a fresh scaffold deploys with no flag under any preset: every file each one writes is already correct.
    for (const preset of ["node", "docker", "nitro"] as const) {
      await expect(generateDeploymentFiles(scaffolded, preset, false), `${preset} on a fresh scaffold`).resolves.toBeUndefined();
    }
  }, 120_000);
});
