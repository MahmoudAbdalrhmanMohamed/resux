import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { SCOPE_CLICK_WAIT_MS, nextRuntimeImportQuery, waitForCondition, writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

// A delegated handler that throws used to be silent: its only sign was a resux:handler-error DOM event, which an
// application that never listened for it never saw. It now reaches the console too, and the event still fires.
describe("a delegated handler that throws", () => {
  it("logs the failure to the console and still dispatches resux:handler-error", async () => {
    // The generated runtime captures its console reference when its module loads, so the console is replaced before
    // that import below.
    const logged: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args.map((value) => String(value)).join(" "));
    };

    try {
      const tempDir = path.join(os.tmpdir(), `resux-handler-error-${Date.now()}`);
      await mkdir(tempDir, { recursive: true });
      const runtimeFile = path.join(tempDir, "runtime-client.mjs");
      const handlerFile = path.join(tempDir, "handler.mjs");
      await writeClientRuntimeModule(runtimeFile);
      await writeFile(
        handlerFile,
        `import { createClientComponent } from ${JSON.stringify(pathToFileURL(runtimeFile).href)};
const __template = [{ type: "interpolation", expression: "direct", bindingId: "b0" }];
async function script() {
  function boom() {
    throw new Error("handler exploded");
  }
  return { direct: "ready", boom };
}
export default createClientComponent({ id: "m0", name: "Boom", file: "Boom.vue", script, template: __template, handlers: ["boom"] });
`,
        "utf8",
      );

      const window = new Window({ url: "http://localhost/" });
      window.document.body.innerHTML = `
        <button data-rx-on-click="s0:m0:boom">Boom</button>
        <span data-rx-text="s0:b0"></span>
      `;
      const seen: Array<Record<string, unknown>> = [];
      window.document.addEventListener("resux:handler-error", (event) => {
        seen.push((event as CustomEvent<Record<string, unknown>>).detail);
      });
      Object.assign(globalThis, {
        document: window.document,
        window,
        location: window.location,
        history: window.history,
        __RESUX__: {
          route: { path: "/", params: {}, query: {} },
          scopes: {
            s0: {
              id: "s0",
              moduleId: "m0",
              state: {},
              asyncData: {},
            },
          },
          modules: {
            m0: pathToFileURL(handlerFile).href,
          },
        },
        __RESUX_INSTALLED__: false,
      });

      await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
      // The delegated dispatcher resumes the scope lazily on the click, so nothing has to be awaited here: the wait that
      // used to sit here looked for the rendered text, never found it, and returned after 1500 ms without saying so.
      // `seen.length > 0` below is what proves the handler ran.
      window.document
        .querySelector("button")!
        .dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
      await waitForCondition(() => seen.length > 0, SCOPE_CLICK_WAIT_MS);

      expect(seen[0]).toMatchObject({ handler: "boom", scopeId: "s0", message: "handler exploded" });
      expect(logged.join("\n")).toContain('[resux] Handler "boom" failed: handler exploded');
    } finally {
      console.error = originalError;
    }
  }, 30000);
});
