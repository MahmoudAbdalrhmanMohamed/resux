// @vitest-environment happy-dom
//
// What the motion primitives are for: an entrance animation that runs once when the component mounts, with the
// preset and timing the consumer asked for, and that does not run at all for someone who asked their system not
// to animate. Content is present whether or not the animation runs, so the assertions are on the animation calls,
// not on the element existing.
import { afterEach, describe, expect, it } from "vitest";
import { RxAutoAnimate, RxMotion, RxReveal } from "../src/ui/index.js";
import { cleanupUi, mountUi, stubAnimate, withReducedMotion } from "./helpers/ui-harness.js";

afterEach(cleanupUi);

const firstKeyframe = (keyframes: unknown) => (keyframes as Array<Record<string, unknown>>)[0] ?? {};

describe("RxMotion animates its root once, with the preset it was given", () => {
  it("runs the preset's keyframes for the requested duration", async () => {
    const animate = stubAnimate();
    try {
      const { root, flush } = mountUi(RxMotion, { preset: "slide-in-left", duration: 250, delay: 40 }, { default: () => "Card" });
      await flush();
      expect(animate.calls).toHaveLength(1);
      expect(animate.calls[0]?.element).toBe(root());
      expect(firstKeyframe(animate.calls[0]?.keyframes)).toMatchObject({ opacity: 0, transform: "translate3d(-40px, 0, 0)" });
      expect(animate.calls[0]?.options).toMatchObject({ duration: 250, delay: 40 });
      expect(root()?.textContent).toBe("Card");
    } finally {
      animate.restore();
    }
  });

  it("falls back to fade-up when no preset is named", async () => {
    const animate = stubAnimate();
    try {
      const { flush } = mountUi(RxMotion, {}, { default: () => "Card" });
      await flush();
      expect(firstKeyframe(animate.calls[0]?.keyframes)).toMatchObject({ transform: "translate3d(0, 30px, 0)" });
    } finally {
      animate.restore();
    }
  });

  it("honours the tag prop for the root element", async () => {
    const animate = stubAnimate();
    try {
      const { root, flush } = mountUi(RxMotion, { tag: "section" }, { default: () => "Card" });
      await flush();
      expect(root()?.tagName).toBe("SECTION");
    } finally {
      animate.restore();
    }
  });

  it("does not animate when unstyled is set, or when the system asks for reduced motion", async () => {
    const animate = stubAnimate();
    try {
      const unstyled = mountUi(RxMotion, { unstyled: true }, { default: () => "Card" });
      await unstyled.flush();
      expect(animate.calls).toHaveLength(0);

      await withReducedMotion(true, async () => {
        const reduced = mountUi(RxMotion, {}, { default: () => "Card" });
        await reduced.flush();
      });
      expect(animate.calls).toHaveLength(0);
    } finally {
      animate.restore();
    }
  });
});

describe("RxReveal animates on mount, which is what it promises", () => {
  it("runs the named preset with its own duration", async () => {
    const animate = stubAnimate();
    try {
      const { root, flush } = mountUi(RxReveal, { preset: "scale-in", duration: 120 }, { default: () => "Panel" });
      await flush();
      expect(animate.calls).toHaveLength(1);
      expect(animate.calls[0]?.element).toBe(root());
      expect(firstKeyframe(animate.calls[0]?.keyframes)).toMatchObject({ transform: "scale3d(0.92, 0.92, 1)" });
      expect(animate.calls[0]?.options).toMatchObject({ duration: 120 });
    } finally {
      animate.restore();
    }
  });

  it("does not animate when unstyled, or when the system asks for reduced motion", async () => {
    const animate = stubAnimate();
    try {
      const unstyled = mountUi(RxReveal, { unstyled: true }, { default: () => "Panel" });
      await unstyled.flush();
      await withReducedMotion(true, async () => {
        const reduced = mountUi(RxReveal, {}, { default: () => "Panel" });
        await reduced.flush();
      });
      expect(animate.calls).toHaveLength(0);
    } finally {
      animate.restore();
    }
  });
});

describe("RxAutoAnimate animates the content it wraps when it mounts", () => {
  it("uses the scale-in keyframes and the configured duration", async () => {
    const animate = stubAnimate();
    try {
      const { root, flush } = mountUi(RxAutoAnimate, { duration: 90 }, { default: () => "Row" });
      await flush();
      expect(animate.calls).toHaveLength(1);
      expect(animate.calls[0]?.element).toBe(root());
      expect(firstKeyframe(animate.calls[0]?.keyframes)).toMatchObject({ transform: "scale3d(0.92, 0.92, 1)" });
      expect(animate.calls[0]?.options).toMatchObject({ duration: 90 });
    } finally {
      animate.restore();
    }
  });

  it("does not animate when unstyled", async () => {
    const animate = stubAnimate();
    try {
      const { flush } = mountUi(RxAutoAnimate, { unstyled: true }, { default: () => "Row" });
      await flush();
      expect(animate.calls).toHaveLength(0);
    } finally {
      animate.restore();
    }
  });
});
