import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decodedPayloadTexts, scanBuiltOutput } from "../src/halal-core/scanner/scanBuiltOutput.js";

// A prerendered page carries its payload as JSON inside the HTML. An escape a project wrote itself is invisible to a
// scan that only reads the HTML: the browser shows the word and the file says \u0645. The framework escapes only &, <
// and > for the HTML context, so decoding recovers those and a project's own escapes - not text the framework hid. The
// values are taken one per line in the payload's own order, so the scan judges what the page will show and never a word
// it invented.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function builtPage(payloadJson: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-payload-scan-"));
  roots.push(root);
  const publicDir = path.join(root, ".output", "public");
  await mkdir(publicDir, { recursive: true });
  await writeFile(
    path.join(publicDir, "index.html"),
    `<!doctype html><html><body><div id="__resux"><h1>page</h1></div>`
    + `<script type="application/json" id="__rx_payload">${payloadJson}</script></body></html>`,
    "utf8",
  );
  return root;
}

// A provider build writes its prerendered pages into its own artefact directory, and a tree that also holds an earlier
// node build keeps `.output` beside it. The payload is only judged if the pass reads the page that ships, so this case
// pins both halves together: the artefact the target wrote, and the decoded payload inside the page in it.
async function providerPage(payloadJson: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-payload-provider-"));
  roots.push(root);
  const staticDir = path.join(root, ".vercel", "output", "static");
  await mkdir(staticDir, { recursive: true });
  await writeFile(
    path.join(staticDir, "index.html"),
    `<!doctype html><html><body><div id="__resux"><h1>page</h1></div>`
    + `<script type="application/json" id="__rx_payload">${payloadJson}</script></body></html>`,
    "utf8",
  );
  const staleDir = path.join(root, ".output", "server");
  await mkdir(staleDir, { recursive: true });
  await writeFile(path.join(staleDir, "index.mjs"), "export const fromEarlierBuild = 1;\n", "utf8");
  return root;
}

describe("the prerendered payload is judged decoded and in order", () => {
  it("decodes the values in document order", () => {
    const html = `<script type="application/json" id="__rx_payload">{"a":"first","b":["second",{"c":"third"}]}</script>`;
    expect(decodedPayloadTexts(html)).toEqual(["first", "second", "third"]);
  });

  it("ignores a payload that is not JSON instead of failing the build", () => {
    const html = `<script type="application/json" id="__rx_payload">{not json</script>`;
    expect(decodedPayloadTexts(html)).toEqual([]);
  });

  it("judges a word a project escaped in its own payload, which the HTML does not say plainly", async () => {
    // The word is written as JSON escapes, so the HTML itself never contains it: the file says \u0642 and the browser
    // shows the letter. Only a scan that decodes the payload can see what the page says.
    const root = await builtPage('{"title":"\\u0642\\u0645\\u0627\\u0631","body":"welcome"}');
    const onDisk = await readFile(path.join(root, ".output", "public", "index.html"), "utf8");
    expect(onDisk).not.toContain("\u0642\u0645\u0627\u0631");
    const scanned = scanBuiltOutput(root).find((finding) => finding.file.endsWith("index.html"));
    expect(scanned?.text).toContain("\u0642\u0645\u0627\u0631");
  });

  it("judges the payload in the page the deploy target wrote, beside an earlier build's artefact", async () => {
    const root = await providerPage('{"title":"\\u0642\\u0645\\u0627\\u0631","body":"welcome"}');
    const scanned = scanBuiltOutput(root, undefined, "vercel");
    const page = scanned.find((finding) => finding.file === ".vercel/output/static/index.html");
    expect(page?.text).toContain("\u0642\u0645\u0627\u0631");
    // Without the target the pass probes, takes the stale .output, and never reads the page that ships - the behaviour
    // this test exists to keep from coming back.
    expect(scanBuiltOutput(root).map((finding) => finding.file)).not.toContain(".vercel/output/static/index.html");
  });

  it("adds nothing when the payload has no strings to judge", () => {
    expect(decodedPayloadTexts('<script type="application/json" id="__rx_payload">{}</script>')).toEqual([]);
  });
});
