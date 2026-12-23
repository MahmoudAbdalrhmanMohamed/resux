import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// "Unknown component <RxButton>" reads like a typo and sends the reader looking for a registration to add, when the
// half they cannot see from the tag is that an Rx* component - or any Vue component - needs a Vue runtime boundary. The
// docs say the same thing in prose (components/button.md, reference/ui.md); the message did not.
//
// What each shape actually does, measured on this build: the same tag renders inside a <VueIsland> and answers 500
// outside one; importing the component in the page's script changes nothing; a components/ file that renders the tag
// fails the same way; and a components/ file that is itself a defineComponent builds and renders its template, so it
// never reaches this message. The message is one sentence for the tag because the renderer cannot tell an Rx* name from
// a misspelling, so it names where page components come from first and the boundary second.

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const page = (body: string, script = "") => `${script}<template><main>${body}</main></template>\n`;
const UI_IMPORT = '<script setup lang="ts">\nimport { RxButton } from "resuxjs/ui";\n</script>\n';

let root = "";
let origin = "";
let server: ReturnType<typeof createServer> | undefined;

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "resux-unknown-component-"));
  for (const dir of ["pages", "components", "islands/vue", "node_modules"]) {
    await mkdir(path.join(root, dir), { recursive: true });
  }
  // The client build resolves `resuxjs` and `resuxjs/ui` from the app, so the checkout stands in for an install.
  await symlink(REPO_ROOT, path.join(root, "node_modules", "resuxjs"), "dir");
  await writeFile(path.join(root, "package.json"), `${JSON.stringify({ name: "unknown-component", private: true, type: "module" })}\n`, "utf8");
  await writeFile(path.join(root, "resux.config.ts"), 'export default defineResuxConfig({ modules: ["resuxjs/ui"] });\n', "utf8");

  await writeFile(path.join(root, "pages", "index.vue"), page("<RxButton>Click</RxButton>"), "utf8");
  await writeFile(path.join(root, "pages", "imported.vue"), page("<RxButton>Click</RxButton>", UI_IMPORT), "utf8");
  await writeFile(path.join(root, "components", "Button.vue"), page("<button>Button</button>"), "utf8");
  // A components/ file that renders the tag in its own template: the same renderer, one indirection away from the page,
  // and a shape a reader will hit in their own code the moment they try to wrap a ui component.
  await writeFile(path.join(root, "components", "Wrapper.vue"), page("<RxButton>Click</RxButton>"), "utf8");
  await writeFile(path.join(root, "pages", "wrapped.vue"), page("<Wrapper />"), "utf8");
  await writeFile(path.join(root, "pages", "typo.vue"), page("<Buton>Click</Buton>"), "utf8");
  await writeFile(path.join(root, "islands", "vue", "RxIsland.vue"), page("<RxButton>Click</RxButton>", UI_IMPORT), "utf8");
  await writeFile(path.join(root, "pages", "island.vue"), page('<VueIsland name="RxIsland" />'), "utf8");
  // <component :is> with a name computed in the page's script: the dynamic-name path, not a literal in the attribute.
  await writeFile(
    path.join(root, "pages", "dynamic.vue"),
    page('<component :is="componentName" />', '<script setup lang="ts">\nconst componentName = "RxButton";\n</script>\n'),
    "utf8",
  );
  await writeFile(
    path.join(root, "pages", "dynamic-known.vue"),
    page('<component :is="componentName" />', '<script setup lang="ts">\nconst componentName = "Button";\n</script>\n'),
    "utf8",
  );

  await buildProject(root);

  const handler = createResuxNodeHandler({ appRoot: root });
  server = createServer((request: IncomingMessage, response: ServerResponse) => handler(request, response));
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}, 240_000);

afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  if (root) {
    await rm(root, { recursive: true, force: true });
  }
});

// What a reader has to work with: the 500 the browser gets, and the line the server prints for it.
async function request(route: string): Promise<{ status: number; body: string; log: string }> {
  const lines: string[] = [];
  const originalError = console.error;
  const originalWarn = console.warn;
  console.error = (...args: unknown[]) => {
    lines.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "));
  };
  console.warn = console.error;
  try {
    const response = await fetch(origin + route);
    const body = await response.text();
    return { status: response.status, body, log: lines.join("\n") };
  } finally {
    console.error = originalError;
    console.warn = originalWarn;
  }
}

describe("a page that writes a component the page renderer cannot render", () => {
  it("names the Vue runtime boundary for an Rx* component written in a page", async () => {
    const { status, log } = await request("/");
    expect(status).toBe(500);
    expect(log).toContain("Unknown component <RxButton>");
    expect(log).toContain("<VueIsland>");
    expect(log).toContain("does not register it with the page renderer");
  }, 60_000);

  it("says the same thing when the component is imported in the page's script", async () => {
    const { status, log } = await request("/imported");
    expect(status).toBe(500);
    expect(log).toContain("Unknown component <RxButton>");
    expect(log).toContain("<VueIsland>");
  }, 60_000);

  it("points a misspelled tag at where page components come from", async () => {
    const { status, log } = await request("/typo");
    expect(status).toBe(500);
    expect(log).toContain("Unknown component <Buton>");
    expect(log).toContain("components/");
  }, 60_000);

  it("says the same thing for a name computed into <component :is>, keeping that site's own sentence", async () => {
    const { status, log } = await request("/dynamic");
    expect(status).toBe(500);
    expect(log).toContain("Unknown component <RxButton> in <component :is>.");
    expect(log).toContain("Use the name of a registered or auto-discovered component.");
    expect(log).toContain("<VueIsland>");
    expect(log).toContain("does not register it with the page renderer");
  }, 60_000);

  it("still renders a component the page does have through the same <component :is>", async () => {
    const { status, body, log } = await request("/dynamic-known");
    expect(status).toBe(200);
    expect(log).not.toContain("Unknown component");
    expect(body).toContain("Button");
  }, 60_000);

  it("says the same thing when a components/ file renders the tag in its own template", async () => {
    const { status, log } = await request("/wrapped");
    expect(status).toBe(500);
    expect(log).toContain("Unknown component <RxButton>");
    expect(log).toContain("<VueIsland>");
    expect(log).toContain("does not register it with the page renderer");
  }, 60_000);

  it("renders the same component inside a Vue island, which is what the message says to do", async () => {
    const { status, body, log } = await request("/island");
    expect(status).toBe(200);
    expect(log).not.toContain("Unknown component");
    expect(body).toContain("data-rx-vue-island");
  }, 60_000);
});
