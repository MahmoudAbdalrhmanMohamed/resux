import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { getStaticResumeBootstrapSource } from "../src/runtime/resume.js";

// The ceiling in the interaction race ends the listening; it does not drop the press. The comment above the then-path
// in __rxScheduleTarget said the press was lost, and that is the sentence a later reader would quote while changing the
// code to match it. These three cases pin what the race actually does: the queued interaction is replayed into the
// target as it stands, a recorded path whose child is gone by then falls back to the boundary, and a load that finishes
// after the ceiling still mounts the island - after the replay.
//
// The bootstrap under test is the one that ships, with the two substitutions a test needs to see the race: the runtime
// import is replaced (never resolves, or resolves late) and the 5000 ms ceiling is shortened to 10 ms.

const CEILING_MS = 10;
const LATE_LOAD_MS = 30;

function bootstrap(load: "never" | "late"): string {
  const importCall = load === "never"
    ? "new Promise(()=>{})"
    : `new Promise((resolve)=>{ window.setTimeout(()=>resolve({}),${LATE_LOAD_MS}); })`;
  return getStaticResumeBootstrapSource(true, false, true)
    .replace("import(request)", importCall)
    .replace("setTimeout(resolve,5000)", `setTimeout(resolve,${CEILING_MS})`);
}

const bootData = '<script type="application/json" id="__rxb">{"e":["click"],"r":"/__resux/runtime-client.mjs","d":false,"v":true}</script>';

function renderIsland(window: Window, inner: string): void {
  window.document.body.innerHTML = [
    bootData,
    `<div id="island" data-rx-vue-island data-rx-vue-trigger="interaction">${inner}</div>`,
  ].join("");
}

function press(window: Window, target: Element): void {
  target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }) as unknown as Event);
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("the interaction ceiling ends the listening, not the press", () => {
  it("replays the queued press into the control it was aimed at", async () => {
    const window = new Window({ url: "http://localhost/" });
    try {
      renderIsland(window, '<button id="control">Go</button>');
      const control = window.document.getElementById("control") as HTMLElement;
      let clicks = 0;
      control.addEventListener("click", () => {
        clicks += 1;
      });
      window.eval(bootstrap("never"));

      press(window, control);
      // The press is held by the boundary's capture listener, not delivered: nothing has reached the control yet.
      expect(clicks).toBe(0);

      await wait(CEILING_MS + 40);
      // The ceiling expired with the load still pending, and the press was replayed rather than dropped.
      expect(clicks).toBe(1);
    } finally {
      await window.happyDOM.close();
    }
  });

  it("sends the replay to the container when the pressed child is gone by then", async () => {
    const window = new Window({ url: "http://localhost/" });
    try {
      renderIsland(window, '<span id="ghost">Go</span>');
      const island = window.document.getElementById("island") as HTMLElement;
      const ghost = window.document.getElementById("ghost") as HTMLElement;
      const landedOn: string[] = [];
      island.addEventListener("click", (event) => {
        landedOn.push((event.target as Element).id);
      });
      window.eval(bootstrap("never"));

      press(window, ghost);
      // The island is not mounted, so the markup the press was aimed at can be gone by the time the ceiling expires.
      ghost.remove();

      await wait(CEILING_MS + 40);
      expect(landedOn).toEqual(["island"]);
    } finally {
      await window.happyDOM.close();
    }
  });

  it("still mounts the island after the replay when the load finishes late", async () => {
    const window = new Window({ url: "http://localhost/" });
    try {
      const order: string[] = [];
      (window as unknown as Record<string, unknown>).__RESUX_ACTIVATE_DEFERRED_TARGET__ = () => {
        order.push("activate");
        return true;
      };
      renderIsland(window, '<button id="control">Go</button>');
      const control = window.document.getElementById("control") as HTMLElement;
      control.addEventListener("click", () => {
        order.push("replay");
      });
      window.eval(bootstrap("late"));

      press(window, control);
      await wait(CEILING_MS + LATE_LOAD_MS + 60);

      // The load is chained to the activation, not to the ceiling: it mounts the island after the press was replayed.
      expect(order).toEqual(["replay", "activate"]);
    } finally {
      await window.happyDOM.close();
    }
  });
});
