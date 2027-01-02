import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
// From source, not the built subpath: the compiler under test reads the same module, and a stale `dist` would make this
// comparison pass against a tree nobody is testing.
import {
  getBuiltinStyleCspHash,
  getResumeBootstrapCspHashes,
  getResumeBootstrapCspVariants,
} from "../src/runtime/resume-csp.js";

// A policy that pins the inline resume bootstrap by hash silently stops the page resuming when that text changes: the
// browser blocks the script, nothing runs, and the build stays green. The build is the only place that knows both the
// configured hash and the hash it is about to emit, so it refuses instead of shipping the break.
async function projectWithCsp(csp: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-csp-bootstrap-"));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>");
  await writeFile(
    path.join(root, "resux.config.ts"),
    `export default defineResuxConfig({
  modules: [
    ["resux:security", { contentSecurityPolicy: ${JSON.stringify(csp)} }]
  ]
})`,
  );
  return root;
}

const STALE_SCRIPT_HASH = "'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='";
const STALE_STYLE_HASH = "'sha256-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB='";

describe("a Content-Security-Policy that pins Resux's inline output by hash", () => {
  it("fails the build when the policy pins the media-bearing bootstrap but not the one beside it", async () => {
    // The hazard the conditional scheduler introduced: a policy copied before it lists only the media-bearing texts,
    // every page without media then emits the other one, and the browser blocks it there. Matching "some" hash is not
    // enough - the counterpart has to come with it.
    const variants = getResumeBootstrapCspVariants();
    const withMedia = variants.find((variant) => !variant.deferred && !variant.resumeAtLoad && variant.hasLazyMedia)!;
    const withoutMedia = variants.find((variant) => !variant.deferred && !variant.resumeAtLoad && !variant.hasLazyMedia)!;
    const partial = await projectWithCsp(`default-src 'self'; script-src 'self' ${withMedia.hash}`);
    await expect(buildProject(partial)).rejects.toThrow(/not the other/);
    await expect(buildProject(partial)).rejects.toThrow(
      new RegExp(withoutMedia.hash.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    // Both halves of the variant a build can emit: the build passes.
    // And the mirror case: pinning only the no-media half blocks every page that carries media.
    const mirror = await projectWithCsp(`default-src 'self'; script-src 'self' ${withoutMedia.hash}`);
    await expect(buildProject(mirror)).rejects.toThrow(/not the other/);
    await expect(buildProject(mirror)).rejects.toThrow(
      new RegExp(withMedia.hash.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    // Both halves of the variant a build can emit: the build passes.
    const both = await projectWithCsp(`default-src 'self'; script-src 'self' ${withMedia.hash} ${withoutMedia.hash}`);
    await expect(buildProject(both)).resolves.toBeTruthy();
  }, 180_000);

  it("fails the build naming the bootstrap hashes this build emits when the configured one is stale", async () => {
    const root = await projectWithCsp(`default-src 'self'; script-src 'self' ${STALE_SCRIPT_HASH}`);

    await expect(buildProject(root)).rejects.toThrow(/pins a script-src hash that this build does not emit/);
    // The message has to carry the value to paste in, or the operator is back to hunting for it.
    await expect(buildProject(root)).rejects.toThrow(
      new RegExp(getResumeBootstrapCspHashes()[0]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
  }, 60_000);

  it("passes when the configured script hashes are ones this build emits", async () => {
    // Both halves of one variant: the bootstrap now has a text with the lazy-media scheduler and one without, and a
    // policy that pins only one of them blocks the other on every page it left out. That is the contract this guard
    // enforces, so the case that passes pins both.
    const root = await projectWithCsp(
      `default-src 'self'; script-src 'self' ${getResumeBootstrapCspHashes()[0]!} ${getResumeBootstrapCspHashes()[1]!}`,
    );

    await expect(buildProject(root)).resolves.toBeDefined();
  }, 60_000);

  it("fails the build naming the built-in style hash when a configured style hash is stale", async () => {
    const root = await projectWithCsp(
      `default-src 'self'; script-src 'self' ${getResumeBootstrapCspHashes()[0]!} ${getResumeBootstrapCspHashes()[1]!}; style-src 'self' ${STALE_STYLE_HASH}`,
    );

    await expect(buildProject(root)).rejects.toThrow(/pins a style-src hash that this build does not emit/);
    await expect(buildProject(root)).rejects.toThrow(
      new RegExp(getBuiltinStyleCspHash().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
  }, 60_000);

  it("passes when the configured style hash is the built-in one", async () => {
    const root = await projectWithCsp(
      `default-src 'self'; script-src 'self' ${getResumeBootstrapCspHashes()[0]!} ${getResumeBootstrapCspHashes()[1]!}; style-src 'self' ${getBuiltinStyleCspHash()}`,
    );

    await expect(buildProject(root)).resolves.toBeDefined();
  }, 60_000);

  it("leaves a policy with no hash alone, and one that allows inline alone", async () => {
    await expect(buildProject(await projectWithCsp("default-src 'self'; script-src 'self'"))).resolves.toBeDefined();
    await expect(
      buildProject(await projectWithCsp(`default-src 'self'; script-src 'self' 'unsafe-inline' ${STALE_SCRIPT_HASH}`)),
    ).resolves.toBeDefined();
  }, 60_000);
});
