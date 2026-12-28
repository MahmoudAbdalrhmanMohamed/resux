import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { getResumeBootstrapSource } from "../src/runtime/resume.js";

// The page that never resumes is the failure this marker exists for: the runtime module 404s, a CSP blocks it, a CDN
// rewrites its URL, or it loads and never registers. A visitor sees server markup that never comes alive, and nothing
// on the page says so. `<html data-rx-resume>` carries the state - pending, resumed, failed - so a developer, a probe
// or a crawler can tell the difference between "still loading" and "never arriving".
//
// The watchdog runs in a real timer, so these cases drive the bootstrap in a child process with a fake document and a
// captured timer rather than waiting ten seconds: what is asserted is the delay it arms, what it does when it fires,
// and that it says nothing at all when the runtime registers.

const runtimeSrc = "data:text/javascript,globalThis.__rxProbeLoaded=1;";

function runBootstrap(options: { fireWatchdog?: boolean; registerFirst?: boolean } = {}): {
  states: string[];
  warnCount: number;
  delay: number | null;
} {
  const source = getResumeBootstrapSource({ eventNames: ["click"], runtimeSrc });
  const script = `
    const states = [];
    const timers = [];
    let warnCount = 0;
    const store = {};
    const dataset = new Proxy(store, {
      set(target, key, value) { target[key] = value; if (key === "rxResume") states.push(value); return true; },
      get(target, key) { return target[key]; },
    });
    const root = {
      get dataset() { return dataset; },
      setAttribute(name, value) { if (name === "data-rx-resume") { dataset.rxResume = value; } },
      getAttribute(name) { return name === "data-rx-resume" ? store.rxResume : null; },
    };
    globalThis.document = {
      documentElement: root,
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll() { return []; },
      querySelector() { return null; },
      createElement() { return { style: {}, setAttribute() {}, appendChild() {} }; },
      body: { appendChild() {}, insertAdjacentHTML() {} },
      readyState: "loading",
    };
    globalThis.window = { addEventListener() {}, removeEventListener() {} };
    globalThis.location = { href: "http://localhost/", pathname: "/", search: "", hash: "" };
    globalThis.history = { pushState() {}, replaceState() {} };
    globalThis.console = { warn: () => { warnCount += 1; }, log() {}, error() {} };
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, delay) => { timers.push({ fn, delay }); return timers.length; };
    globalThis.clearTimeout = () => {};
    ${source}
    const watchdog = timers[timers.length - 1];
    ${options.registerFirst ? "clearTimeout(globalThis.__rxWatch); root.dataset.rxResume = 'resumed';" : ""}
    ${options.fireWatchdog ? "watchdog.fn();" : ""}
    process.stdout.write(JSON.stringify({ states, warnCount, delay: watchdog ? watchdog.delay : null }));
  `;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  return JSON.parse(out.trim());
}

describe("the resume marker", () => {
  it("is pending as soon as the bootstrap runs, with a ten second watchdog armed", () => {
    const result = runBootstrap();
    expect(result.states[0]).toBe("pending");
    expect(result.delay).toBe(10_000);
    expect(result.warnCount, "a page that is still loading says nothing").toBe(0);
  });

  it("goes failed, with one console line, when the runtime never registers", () => {
    const result = runBootstrap({ fireWatchdog: true });
    expect(result.states).toContain("failed");
    expect(result.warnCount, "one line, not a stream of them").toBe(1);
  });

  it("says nothing when the runtime registers inside the window", () => {
    const result = runBootstrap({ registerFirst: true });
    expect(result.states).toEqual(["pending", "resumed"]);
    expect(result.warnCount).toBe(0);
  });
});
