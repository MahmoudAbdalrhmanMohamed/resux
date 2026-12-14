// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp, defineComponent, h, nextTick } from "vue";
import { RxMotion, RxReveal } from "../src/ui/index.js";

// The UI module documents `animations.defaultPreset`:
//
//   modules: [['resuxjs/ui', { animations: { enabled: true, defaultPreset: 'scale-in' } }]]
//
// The module wrote it into public runtime config and nothing read it, so a project that configured a preset got the
// hardcoded fade-up instead, with the configured name visible only in the manifest. RxMotion and RxReveal now read it
// from the runtime config the app exposes on the global, and an explicit preset prop still wins.

const mounted: Array<() => void> = [];
const globals = globalThis as Record<string, unknown>;

afterEach(() => {
  while (mounted.length) mounted.pop()?.();
  document.body.innerHTML = "";
  delete globals.__RESUX_APP__;
  delete globals.__RESUX_RUNTIME_CONFIG__;
});

type Call = { keyframes: unknown; options: Record<string, unknown> };
let animations: Call[] = [];

beforeEach(() => {
  animations = [];
  (window.HTMLElement.prototype as unknown as { animate?: unknown }).animate = function animate(
    keyframes: unknown,
    options: Record<string, unknown>,
  ) {
    animations.push({ keyframes, options });
    return { finished: Promise.resolve(), cancel() {}, finish() {}, addEventListener() {}, removeEventListener() {} };
  };
});

function mount(component: unknown, props: Record<string, unknown>): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const app = createApp(defineComponent({ setup: () => () => h(component as never, props) }));
  app.mount(container);
  mounted.push(() => app.unmount());
  return container;
}

function keyframes(): string {
  expect(animations.length, "the primitive ran an animation").toBeGreaterThan(0);
  return JSON.stringify(animations[0].keyframes);
}

// This is the shape the client runtime actually publishes: `__RESUX_APP__.$config` is the resolved runtime config.
function configureDefaultPreset(preset: string) {
  globals.__RESUX_APP__ = { $config: { public: { ui: { animations: { enabled: true, defaultPreset: preset } } } } };
}

describe("the UI module's animations.defaultPreset", () => {
  it("RxMotion uses the configured preset when it is given none", async () => {
    configureDefaultPreset("scale-in");
    mount(RxMotion, {});
    await nextTick();
    expect(keyframes()).toContain("scale");
  });

  it("RxReveal uses the configured preset when it is given none", async () => {
    configureDefaultPreset("slide-in-left");
    mount(RxReveal, {});
    await nextTick();
    expect(keyframes()).toContain("translate3d(-");
  });

  it("an explicit preset prop still wins", async () => {
    configureDefaultPreset("scale-in");
    mount(RxMotion, { preset: "slide-in-right" });
    await nextTick();
    expect(keyframes()).toContain("translate3d(40px, 0, 0)");
  });

  it("falls back to fade-up when nothing is configured", async () => {
    mount(RxMotion, {});
    await nextTick();
    expect(keyframes()).toContain("translate3d(0, 30px, 0)");
  });
});
