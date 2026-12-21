import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadResuxDeployConfig } from "../src/deploy/common.js";
import { resolveDeployment } from "../src/deploy/index.js";

// Which deploy config decides the build being made.
//
// `resux build` compiles resux.config.* into <outDir>/server/config.mjs partway through the build, after the Halal
// guard has already asked whether this build is a deployment. So at the moment of the question, the compiled copy on
// disk belongs to the previous build, and reading it first meant a project that switched deploy.target to a provider
// kept passing the guard without a signing secret for one build.
//
// These cases pin the rule that replaced it: the source config decides what it names, the compiled copy answers only
// what the source cannot - a computed value, or an output directory with no source beside it.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function project(options: {
  sourceTarget?: string;
  sourceBody?: string;
  compiledTarget?: string;
  compiledPreset?: string;
}): Promise<{ appRoot: string; outDir: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-config-"));
  roots.push(root);
  const appRoot = path.join(root, "app");
  const outDir = path.join(appRoot, ".resux");
  await mkdir(outDir, { recursive: true });

  if (options.sourceBody !== undefined) {
    await writeFile(path.join(appRoot, "resux.config.ts"), options.sourceBody);
  } else if (options.sourceTarget !== undefined) {
    await writeFile(
      path.join(appRoot, "resux.config.ts"),
      `export default defineResuxConfig({\n  deploy: {\n    target: "${options.sourceTarget}"\n  }\n})\n`,
    );
  }

  if (options.compiledTarget !== undefined) {
    await mkdir(path.join(outDir, "server"), { recursive: true });
    const preset = options.compiledPreset !== undefined ? `, nitroPreset: "${options.compiledPreset}"` : "";
    await writeFile(
      path.join(outDir, "server", "config.mjs"),
      `export default { deploy: { target: "${options.compiledTarget}"${preset} } };\n`,
    );
  }

  return { appRoot, outDir };
}

describe("the source config decides the build being made", () => {
  it("source vercel wins over a compiled auto from the previous build", async () => {
    const { appRoot, outDir } = await project({ sourceTarget: "vercel", compiledTarget: "auto" });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "vercel" });
  });

  it("source auto wins over a compiled vercel, so a target the project dropped stops arming the guard", async () => {
    const { appRoot, outDir } = await project({ sourceTarget: "auto", compiledTarget: "vercel" });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "auto" });
  });

  it("source auto does not inherit the previous build's preset, so check does not arm a provider's guard", async () => {
    // The shape that was still broken: built once as vercel with its preset, then the source switched back to auto
    // with nothing rebuilt in between. The compiled preset survived the merge, readExplicitNitroPreset called it
    // explicit, and `resux check` warned that the project deploys to vercel and needs a signing secret.
    const { appRoot, outDir } = await project({
      sourceTarget: "auto",
      compiledTarget: "vercel",
      compiledPreset: "vercel",
    });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "auto" });
    const deployment = await resolveDeployment(appRoot, outDir, {} as NodeJS.ProcessEnv);
    expect(deployment.target).not.toBe("vercel");
    expect(deployment.isProductionDeployment).toBe(false);
    expect(deployment.reason).not.toContain("explicit Nitro preset");
  });

  it("a preset that came from the previous build says so instead of calling itself explicit", async () => {
    // A source that names no target leaves the compiled copy to answer, which is allowed; what it must not do is let
    // the answer read as something the project asked for.
    const { appRoot, outDir } = await project({
      sourceBody: "export default defineResuxConfig({\n  deploy: {}\n})\n",
      compiledTarget: "vercel",
      compiledPreset: "vercel",
    });
    const deployment = await resolveDeployment(appRoot, outDir, {} as NodeJS.ProcessEnv);
    expect(deployment.reason).toBe("the previous build's compiled config deploy.nitroPreset");
  });

  it("an unchanged project reads the same target either way", async () => {
    const { appRoot, outDir } = await project({ sourceTarget: "vercel", compiledTarget: "vercel" });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "vercel" });
  });

  it("a config with no deploy block does not inherit the previous build's target", async () => {
    // A project that configures no deploy block is saying it has no target. Letting the compiled copy answer made a
    // stale directory decide the current build: built once as static, then changed to configure nothing, it kept
    // building as static.
    const { appRoot, outDir } = await project({
      sourceBody: "export default defineResuxConfig({\n  modules: []\n})\n",
      compiledTarget: "static",
    });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({});
  });

  it("with no source config the compiled one still answers", async () => {
    const { appRoot, outDir } = await project({ compiledTarget: "netlify" });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "netlify" });
  });

  it("with no compiled config the source still answers", async () => {
    const { appRoot, outDir } = await project({ sourceTarget: "cloudflare" });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "cloudflare" });
  });

  it("with neither, the answer is empty rather than an invented target", async () => {
    const { appRoot, outDir } = await project({});
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({});
  });

  it("a target the source reader cannot see keeps the compiled value", async () => {
    // `target: process.env.DEPLOY_TARGET` is not a literal, so the source reader yields nothing for it. The compiled
    // copy from the previous build is then the only evidence there is, and using it is the fallback's whole purpose.
    const { appRoot, outDir } = await project({
      sourceBody: 'export default defineResuxConfig({\n  deploy: { target: process.env.DEPLOY_TARGET }\n})\n',
      compiledTarget: "vercel",
    });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "vercel" });
  });

  it("a source deploy block with no target still falls back for the preset", async () => {
    const { appRoot, outDir } = await project({
      sourceBody: 'export default defineResuxConfig({\n  deploy: { nitroPreset: "vercel" }\n})\n',
      compiledTarget: "auto",
    });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "auto", nitroPreset: "vercel" });
  });

  // The masking these cases cover was deleted once, along with the cases, and CI stayed green: a comment or a string
  // is where a config's structure stops being structure, and every shape below decided a build the wrong way when it
  // was read as code.

  it("a commented-out auto above a live vercel still arms the guard", async () => {
    const { appRoot, outDir } = await project({
      sourceBody: [
        "export default defineResuxConfig({",
        "  deploy: {",
        '    // target: "auto",',
        '    target: "vercel",',
        "  },",
        "})",
        "",
      ].join("\n"),
      compiledTarget: "auto",
    });
    // Read as auto, this build is judged a non-deployment and ships a production artifact with no signing secret.
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "vercel" });
  });

  it("a commented-out vercel above a live auto does not arm the guard", async () => {
    const { appRoot, outDir } = await project({
      sourceBody: [
        "export default defineResuxConfig({",
        "  deploy: {",
        '    // target: "vercel",',
        '    target: "auto",',
        "  },",
        "})",
        "",
      ].join("\n"),
      compiledTarget: "vercel",
    });
    // Read as vercel, this build fails for a signing secret it never needed.
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "auto" });
  });

  it("a block comment cannot answer either", async () => {
    const { appRoot, outDir } = await project({
      sourceBody: [
        "export default defineResuxConfig({",
        "  deploy: {",
        '    /* target: "auto",',
        '       kept for the day we go back */',
        '    target: "netlify",',
        "  },",
        "})",
        "",
      ].join("\n"),
      compiledTarget: "auto",
    });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "netlify" });
  });

  it("a commented-out preset does not name the deployment", async () => {
    const { appRoot, outDir } = await project({
      sourceBody: [
        "export default defineResuxConfig({",
        "  deploy: {",
        '    // nitroPreset: "vercel",',
        '    target: "auto",',
        "  },",
        "})",
        "",
      ].join("\n"),
      compiledTarget: "vercel",
    });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "auto" });
  });

  it("a closing brace inside a comment does not end the block early", async () => {
    // A commented-out line that closes something is ordinary in a config being edited, and reading it as structure
    // ends the deploy block before the live target and hands the answer back to the previous build.
    const { appRoot, outDir } = await project({
      sourceBody: [
        "export default defineResuxConfig({",
        "  deploy: {",
        "    // the shape this replaced closed the block here: }",
        '    target: "cloudflare",',
        "  },",
        "})",
        "",
      ].join("\n"),
      compiledTarget: "auto",
    });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "cloudflare" });
  });

  it("a comment-looking sequence inside a string value is still a value", async () => {
    // The masking has to know where a string ends. A value holding `//` or `/*` is not a comment, and the option after
    // it on the same line still counts.
    const { appRoot, outDir } = await project({
      sourceBody: [
        "export default defineResuxConfig({",
        "  deploy: {",
        '    publicUrl: "https://shop.example.test/app", target: "vercel",',
        '    note: "not /* a comment */ either",',
        "  },",
        "})",
        "",
      ].join("\n"),
      compiledTarget: "auto",
    });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "vercel" });
  });

  it("a brace inside a string value does not end the block early", async () => {
    const { appRoot, outDir } = await project({
      sourceBody: [
        "export default defineResuxConfig({",
        "  deploy: {",
        '    note: "a } in a value",',
        '    target: "static",',
        "  },",
        "})",
        "",
      ].join("\n"),
      compiledTarget: "auto",
    });
    expect(await loadResuxDeployConfig(appRoot, outDir)).toEqual({ target: "static" });
  });
});
