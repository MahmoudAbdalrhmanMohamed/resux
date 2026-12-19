import { describe, expect, it, vi } from "vitest";
import { openInBrowser } from "../src/cli.ts";

// `--open` reaches for the platform's browser opener (xdg-open, open, cmd start). A container, a headless CI box and a
// minimal image have none of them, and Node throws an unhandled `error` event on a child process whose spawn failed.
// That ended the server after it had already printed its address: `resux dev --open` said where the app was and then
// exited. The flag is a convenience, so a missing opener is a note, not a reason to stop serving.

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe("--open when the platform has no browser opener", () => {
  it("warns with the address and the reason instead of ending the process", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      openInBrowser("http://localhost:3000", {
        file: "resux-test-no-such-browser-opener",
        args: ["http://localhost:3000"],
      });
      // An unhandled 'error' event is thrown on the next tick; without the handler this test fails the run instead of
      // reaching the assertion, which is what makes it a test of the fix rather than of the message.
      await settle();
      const messages = warn.mock.calls.map((call) => String(call[0])).join("\n");
      expect(messages).toContain("Could not open http://localhost:3000 in a browser");
      expect(messages).toContain("resux-test-no-such-browser-opener");
      expect(messages).toContain("still running");
    } finally {
      warn.mockRestore();
    }
  });

  it("says nothing when the opener exists", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // `true` exits 0 and ignores its arguments: a stand-in for an opener that ran.
      openInBrowser("http://localhost:3000", { file: "true", args: ["http://localhost:3000"] });
      await settle();
      expect(warn.mock.calls.map((call) => String(call[0])).join("\n")).not.toContain("Could not open");
    } finally {
      warn.mockRestore();
    }
  });
});
