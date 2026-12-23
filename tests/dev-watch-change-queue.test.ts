import { describe, expect, it, vi } from "vitest";
import { createDevChangeQueue } from "../src/dev-watch.js";

// One save reaches the dev server several times: Vite's watcher and the node watcher here both see it, an atomic save is
// a write plus a rename, and the fallback poller can see the same edit. Each event used to cost a compile of the whole
// app, so a keystroke-save rebuilt it several times over. The queue is what makes one save one rebuild.
describe("coalescing dev change events", () => {
  it("turns a burst of events into one call, naming the last path", () => {
    vi.useFakeTimers();
    try {
      const settled: string[] = [];
      const queue = createDevChangeQueue((changedPath) => settled.push(changedPath), { delayMs: 80 });
      queue.push("/app/pages/index.vue");
      queue.push("/app/pages/index.vue");
      queue.push("/app/pages/about.vue");
      expect(settled).toEqual([]);
      vi.advanceTimersByTime(79);
      expect(settled).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(settled).toEqual(["/app/pages/about.vue"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a second save after the first has settled as its own rebuild", () => {
    vi.useFakeTimers();
    try {
      const settled: string[] = [];
      const queue = createDevChangeQueue((changedPath) => settled.push(changedPath), { delayMs: 80 });
      queue.push("/app/pages/index.vue");
      vi.advanceTimersByTime(100);
      queue.push("/app/pages/index.vue");
      vi.advanceTimersByTime(100);
      expect(settled).toEqual(["/app/pages/index.vue", "/app/pages/index.vue"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for the quiet window to end, however long the burst is", () => {
    vi.useFakeTimers();
    try {
      const settled: string[] = [];
      const queue = createDevChangeQueue((changedPath) => settled.push(changedPath), { delayMs: 80 });
      for (let index = 0; index < 10; index += 1) {
        queue.push(`/app/pages/page-${index}.vue`);
        vi.advanceTimersByTime(20);
      }
      expect(settled).toEqual([]);
      vi.advanceTimersByTime(80);
      expect(settled).toEqual(["/app/pages/page-9.vue"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
