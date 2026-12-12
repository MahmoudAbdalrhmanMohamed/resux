import { EventEmitter } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createDevSourceWatcher,
  describeDevWatchError,
  devWatchIgnored,
  devWatchTargets,
} from "../src/dev-watch.js";

// `resux dev` watched the dependency tree: it added the whole app root with a "**/*" glob, and chokidar 4/5 read a
// glob as a literal path, so node_modules was walked and one inotify watch per directory was taken. On a box whose
// fs.inotify.max_user_watches was lower than the scaffold's file count the watcher emitted ENOSPC per file, and the
// unhandled 'error' event ended the dev server. A scaffold has 8,442 files under node_modules; the limit was 8,413.

async function fixtureRoot(): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-dev-watch-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "middleware"), { recursive: true });
  await mkdir(path.join(root, "node_modules", "vue", "dist"), { recursive: true });
  await mkdir(path.join(root, "node_modules", "resuxjs", "dist"), { recursive: true });
  await writeFile(path.join(root, "app.vue"), "<template><div><slot /></div></template>");
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(path.join(root, "node_modules", "vue", "dist", "vue.mjs"), "export default 1;\n");
  await writeFile(path.join(root, "node_modules", "resuxjs", "dist", "index.js"), "export default 1;\n");
  return root;
}

describe("the paths a dev watcher watches", () => {
  it("covers the app's source and never the dependency tree", async () => {
    const root = await fixtureRoot();
    const targets = devWatchTargets(root).map((target) => path.relative(root, target));

    expect(targets).toContain("pages");
    expect(targets).toContain("middleware");
    expect(targets).toContain("app.vue");
    expect(targets.some((target) => target.startsWith("node_modules"))).toBe(false);
  });

  it("ignores the dependency tree and generated output, and keeps source paths", async () => {
    const root = await fixtureRoot();
    expect(devWatchIgnored(path.join(root, "node_modules", "vue", "dist", "vue.mjs"), root)).toBe(true);
    expect(devWatchIgnored(path.join(root, "node_modules"), root)).toBe(true);
    expect(devWatchIgnored(path.join(root, ".resux", "manifest.json"), root, path.join(root, ".resux"))).toBe(true);
    expect(devWatchIgnored(path.join(root, ".git", "HEAD"), root)).toBe(true);
    expect(devWatchIgnored(path.join(root, "pages", "index.vue"), root)).toBe(false);
  });
});

describe("a dev source watcher", () => {
  it("watches no path inside the dependency tree", async () => {
    const root = await fixtureRoot();
    const watched: string[] = [];
    const fakeWatch = vi.fn((target: string) => {
      watched.push(target);
      return Object.assign(new EventEmitter(), { close: () => {} }) as never;
    });

    createDevSourceWatcher(root, { onChange: () => {}, watchImpl: fakeWatch as never });

    expect(watched.length).toBeGreaterThan(0);
    expect(watched.some((target) => target.includes(`${path.sep}node_modules${path.sep}`))).toBe(false);
  });

  it("reports a watcher that runs out of watches instead of throwing an unhandled error", async () => {
    const root = await fixtureRoot();
    const onError = vi.fn();
    const watchers: EventEmitter[] = [];
    const fakeWatch = vi.fn(() => {
      const watcher = Object.assign(new EventEmitter(), { close: () => {} });
      watchers.push(watcher);
      return watcher as never;
    });

    createDevSourceWatcher(root, { onChange: () => {}, onError, watchImpl: fakeWatch as never });

    const failure = Object.assign(new Error("ENOSPC: System limit for number of file watchers reached"), { code: "ENOSPC" });
    // An unhandled 'error' event would throw here and take the dev server with it.
    expect(() => watchers[0]!.emit("error", failure)).not.toThrow();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toMatchObject({ code: "ENOSPC" });

    // A second error from the same watcher is not reported again.
    watchers[0]!.emit("error", failure);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("keeps going when watching a target throws synchronously, and reports it once", async () => {
    const root = await fixtureRoot();
    const onError = vi.fn();
    let calls = 0;
    const fakeWatch = vi.fn(() => {
      calls += 1;
      if (calls === 1) {
        throw Object.assign(new Error("ENOSPC: System limit for number of file watchers reached"), { code: "ENOSPC" });
      }
      return Object.assign(new EventEmitter(), { close: () => {} }) as never;
    });

    let watcher: ReturnType<typeof createDevSourceWatcher> | undefined;
    expect(() => {
      watcher = createDevSourceWatcher(root, { onChange: () => {}, onError, watchImpl: fakeWatch as never });
    }).not.toThrow();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toMatchObject({ code: "ENOSPC" });
    expect(onError.mock.calls[0]?.[1]).toBe(watcher!.targets[0]);
    // The other targets were still watched.
    expect(fakeWatch.mock.calls.length).toBe(watcher!.targets.length);
  });

  it("still reports changes from the watchers that are alive", async () => {
    const root = await fixtureRoot();
    const onChange = vi.fn();
    const listeners: Array<(event: string, filename: string) => void> = [];
    const fakeWatch = vi.fn((_target: string, _options: unknown, listener: (event: string, filename: string) => void) => {
      listeners.push(listener);
      return Object.assign(new EventEmitter(), { close: () => {} }) as never;
    });

    createDevSourceWatcher(root, { onChange, watchImpl: fakeWatch as never });
    listeners[0]!("change", "index.vue");

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]?.[0]).toMatch(/index\.vue$/);
  });

  it("tells the user what happened and what to raise", () => {
    const message = describeDevWatchError(Object.assign(new Error("x"), { code: "ENOSPC" }), "/app/pages");
    expect(message).toContain("ENOSPC");
    expect(message).toContain("fs.inotify.max_user_watches");
    expect(message).toContain("keeps running");
  });
});
