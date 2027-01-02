import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";
import { getStaticResumeBootstrapSource } from "../src/runtime/resume.js";

// The bootstrap loads the runtime with a dynamic import. When that import fails - a wrong URL, a 404, a CSP that blocks
// the chunk - the page keeps the server-rendered markup and every interaction does nothing. Both load paths used to end
// in an empty catch, so nothing reached the console at all, which is the hardest kind of bug to report from a browser.
//
// The import call is swapped for a rejected promise here; everything else in the bootstrap runs exactly as it ships.

const bootstrapWithFailingImport = () =>
  getStaticResumeBootstrapSource(false, false, true).replace(
    "import(request)",
    'Promise.reject(new Error("runtime chunk is not there"))',
  );

function renderPage(window: Window): HTMLElement {
  window.document.body.innerHTML = [
    '<script type="application/json" id="__rxb">{"e":["click"],"r":"/__resux/runtime-client.mjs","d":false,"v":false}</script>',
    '<button id="go" data-rx-on-click="s0:c0:go">Go</button>',
  ].join("");
  return window.document.getElementById("go") as HTMLElement;
}

function click(window: Window, target: HTMLElement): void {
  target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }) as unknown as Event);
}

describe("the bootstrap reports a runtime that never loads", () => {
  it("warns once across repeated failed interactions, not once per click", async () => {
    const window = new Window({ url: "http://localhost/" });
    const warn = vi.spyOn(window.console, "warn").mockImplementation(() => {});
    try {
      const button = renderPage(window);
      window.eval(bootstrapWithFailingImport());
      click(window, button);
      await new Promise((resolve) => setTimeout(resolve, 20));
      click(window, button);
      await new Promise((resolve) => setTimeout(resolve, 20));

      const messages = warn.mock.calls.map((call) => String(call[0] ?? ""));
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain("client runtime failed to start");
    } finally {
      warn.mockRestore();
      await window.happyDOM.close();
    }
  });
});
