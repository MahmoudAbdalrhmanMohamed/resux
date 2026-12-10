import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-docker-non-root-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  return root;
}

const generateDocker = async (): Promise<string> => {
  const root = await createApp();
  await generateDeploymentFiles(root, "docker", true);
  return readFile(path.join(root, "Dockerfile"), "utf8");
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
    const dockerfile = await readFile(path.join(root, "Dockerfile"), "utf8");
    const guide = await readFile(path.join(root, "DEPLOYMENT.md"), "utf8");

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

  it("ships the same Dockerfile in the default template, so a scaffolded app is not behind the generator", async () => {
    const generated = await generateDocker();
    const template = await readFile(new URL("../templates/default/Dockerfile", import.meta.url), "utf8");
    expect(template).toBe(generated);
  });
});
