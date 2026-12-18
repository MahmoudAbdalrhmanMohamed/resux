// @vitest-environment happy-dom
//
// What each display primitive is for, pinned by the thing a user would notice breaking.
//
// These are the components whose whole job is the element they render and the meaning that element carries: a
// button that must not submit its form, an alert a screen reader announces, an avatar that shows a person when
// there is no image. The promise is taken from resux-docs docs/components/<name>.md; where the docs and the source
// disagree the test follows the docs and the source is the defect, unless the disagreement is only about an
// internal class name, which is recorded in the PR rather than turned into a failing test.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RxAlert,
  RxAvatar,
  RxBadge,
  RxButton,
  RxCard,
  RxDivider,
  RxIcon,
  RxKbd,
  RxSkeleton
} from "../src/ui/index.js";
import { cleanupUi, click, mountUi } from "./helpers/ui-harness.js";

afterEach(cleanupUi);

describe("RxButton is a real button, so the platform decides what pressing it does", () => {
  it("does not submit the form it sits in unless type is submit", async () => {
    const submitted = vi.fn();
    const { root, flush } = mountUi(RxButton, {}, { default: () => "Save" }, (child) => {
      const form = document.createElement("form");
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        submitted();
      });
      form.appendChild(child);
      document.body.appendChild(form);
      return child;
    });
    await flush();
    const button = root() as HTMLButtonElement;
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    click(button);
    await flush();
    expect(submitted).not.toHaveBeenCalled();
  });

  it("submits the form when the consumer asks for type=submit", async () => {
    const submitted = vi.fn();
    const { root, flush } = mountUi(RxButton, { type: "submit" }, { default: () => "Send" }, (child) => {
      const form = document.createElement("form");
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        submitted();
      });
      form.appendChild(child);
      document.body.appendChild(form);
      return child;
    });
    await flush();
    click(root());
    await flush();
    expect(submitted).toHaveBeenCalledTimes(1);
  });

  it("a disabled button does not reach its click listener", async () => {
    const seen = vi.fn();
    const { root, flush } = mountUi(RxButton, { disabled: true, onClick: seen }, { default: () => "Save" });
    await flush();
    const button = root() as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    click(button);
    await flush();
    expect(seen).not.toHaveBeenCalled();
  });

  it("a click listener on the tag receives the click, with the variant and size classes applied", async () => {
    const seen = vi.fn();
    const { root, flush } = mountUi(RxButton, { variant: "ghost", size: "lg", onClick: seen }, { default: () => "Go" });
    await flush();
    const button = root() as HTMLButtonElement;
    click(button);
    await flush();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(button.classList.contains("rx-btn")).toBe(true);
    expect(button.classList.contains("rx-btn-ghost")).toBe(true);
    expect(button.classList.contains("rx-btn-lg")).toBe(true);
  });
});

describe("RxCard is a visual container that keeps the content and the consumer's own attributes", () => {
  it("renders its slot inside a div, with the variant modifier", async () => {
    const { root, flush } = mountUi(RxCard, { variant: "glass", id: "panel" }, { default: () => "Body" });
    await flush();
    const card = root() as HTMLElement;
    expect(card.tagName).toBe("DIV");
    expect(card.textContent).toContain("Body");
    expect(card.id).toBe("panel");
    expect(card.classList.contains("rx-card")).toBe(true);
    expect(card.classList.contains("rx-card-glass")).toBe(true);
  });

  it("the default variant adds no modifier class, and unstyled drops the Resux classes but keeps the content", async () => {
    const plain = mountUi(RxCard, {}, { default: () => "A" });
    await plain.flush();
    expect((plain.root() as HTMLElement).className).toBe("rx-card");

    const headless = mountUi(RxCard, { unstyled: true, class: "mine" }, { default: () => "B" });
    await headless.flush();
    const card = headless.root() as HTMLElement;
    expect(card.className).toBe("mine");
    expect(card.textContent).toContain("B");
  });
});

describe("RxBadge is a non-interactive label", () => {
  it("renders its text in a span and carries the variant class", async () => {
    const { root, flush } = mountUi(RxBadge, { variant: "success" }, { default: () => "Shipped" });
    await flush();
    const badge = root() as HTMLElement;
    expect(badge.tagName).toBe("SPAN");
    expect(badge.textContent).toBe("Shipped");
    expect(badge.classList.contains("rx-badge")).toBe(true);
    expect(badge.classList.contains("rx-badge-success")).toBe(true);
  });

  it("stays a span with the consumer's class when unstyled", async () => {
    const { root, flush } = mountUi(RxBadge, { unstyled: true, class: "tag" }, { default: () => "beta" });
    await flush();
    expect((root() as HTMLElement).className).toBe("tag");
    expect((root() as HTMLElement).textContent).toBe("beta");
  });
});

describe("RxAvatar shows the person, with an image when there is one and initials when there is not", () => {
  it("renders the image with its alt text when src is given", async () => {
    const { root, flush } = mountUi(RxAvatar, { src: "/me.png", alt: "Mona" });
    await flush();
    const img = root()?.querySelector("img") as HTMLImageElement;
    expect(img).not.toBeNull();
    expect(img.getAttribute("src")).toBe("/me.png");
    expect(img.getAttribute("alt")).toBe("Mona");
    expect(root()?.querySelector(".rx-avatar-fallback")).toBeNull();
  });

  it("falls back to the first two characters of alt, upper-cased, when there is no image", async () => {
    const { root, flush } = mountUi(RxAvatar, { alt: "mona" });
    await flush();
    expect(root()?.querySelector("img")).toBeNull();
    expect(root()?.querySelector(".rx-avatar-fallback")?.textContent).toBe("MO");
  });

  it("shows the status dot only when a status is set", async () => {
    const withStatus = mountUi(RxAvatar, { alt: "Mona", status: "online" });
    await withStatus.flush();
    expect(withStatus.root()?.querySelector(".rx-status-online")).not.toBeNull();

    const without = mountUi(RxAvatar, { alt: "Mona" });
    await without.flush();
    expect(without.root()?.querySelector(".rx-avatar-status")).toBeNull();
  });
});

describe("RxAlert is announced, and dismissing it is the parent's decision", () => {
  it("carries role=alert and renders title and body", async () => {
    const { root, flush } = mountUi(RxAlert, { title: "Heads up", variant: "warning" }, { default: () => "Disk is full" });
    await flush();
    const alert = root() as HTMLElement;
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.querySelector(".rx-alert-title")?.textContent).toBe("Heads up");
    expect(alert.textContent).toContain("Disk is full");
    expect(alert.classList.contains("rx-alert-warning")).toBe(true);
  });

  it("the close button emits dismiss and leaves the alert on screen for the parent to remove", async () => {
    const dismissed = vi.fn();
    const { root, flush } = mountUi(RxAlert, { dismissible: true, onDismiss: dismissed }, { default: () => "Saved" });
    await flush();
    const close = root()?.querySelector(".rx-alert-close");
    expect(close?.textContent).toBe("×");
    click(close ?? null);
    await flush();
    expect(dismissed).toHaveBeenCalledTimes(1);
    // Documented: "RxAlert does not change its own visibility. The parent must remove/hide it."
    expect(root()).not.toBeNull();
  });

  it("renders no close button unless the alert is dismissible", async () => {
    const { root, flush } = mountUi(RxAlert, {}, { default: () => "Saved" });
    await flush();
    expect(root()?.querySelector(".rx-alert-close")).toBeNull();
  });
});

describe("RxDivider is a visual separator that can carry a label", () => {
  it("renders the label and the orientation modifier", async () => {
    const { root, flush } = mountUi(RxDivider, { label: "or" });
    await flush();
    const divider = root() as HTMLElement;
    expect(divider.querySelector(".rx-divider-label")?.textContent).toBe("or");
    expect(divider.classList.contains("rx-divider-horizontal")).toBe(true);
  });

  it("an unstyled divider keeps the label and drops the Resux classes", async () => {
    const { root, flush } = mountUi(RxDivider, { label: "or", unstyled: true, class: "rule" });
    await flush();
    const divider = root() as HTMLElement;
    expect(divider.className).toBe("rule");
    expect(divider.textContent).toBe("or");
  });
});

describe("RxKbd renders the semantic element for input notation", () => {
  it("renders a kbd element containing the keys", async () => {
    const { root, flush } = mountUi(RxKbd, {}, { default: () => "Ctrl+K" });
    await flush();
    const kbd = root() as HTMLElement;
    expect(kbd.tagName).toBe("KBD");
    expect(kbd.textContent).toBe("Ctrl+K");
    expect(kbd.classList.contains("rx-kbd")).toBe(true);
  });

  it("unstyled keeps the kbd element and drops the class", async () => {
    const { root, flush } = mountUi(RxKbd, { unstyled: true }, { default: () => "Esc" });
    await flush();
    expect((root() as HTMLElement).tagName).toBe("KBD");
    expect((root() as HTMLElement).className).toBe("");
  });
});

describe("RxSkeleton reserves the space the content will take", () => {
  it("applies the requested width, height and radius as inline styles", async () => {
    const { root, flush } = mountUi(RxSkeleton, { width: "12rem", height: "2rem", rounded: "9999px" });
    await flush();
    const skeleton = root() as HTMLElement;
    expect(skeleton.classList.contains("rx-skeleton")).toBe(true);
    expect(skeleton.style.width).toBe("12rem");
    expect(skeleton.style.height).toBe("2rem");
    expect(skeleton.style.borderRadius).toBe("9999px");
  });

  it("falls back to the documented default box when nothing is given", async () => {
    const { root, flush } = mountUi(RxSkeleton, {});
    await flush();
    const skeleton = root() as HTMLElement;
    expect(skeleton.style.width).toBe("100%");
    expect(skeleton.style.height).toBe("1rem");
  });
});

describe("RxIcon is the UI-package icon placeholder, sized and coloured by its props", () => {
  it("renders the name placeholder inside a span carrying the class, the size and the colour", async () => {
    const { root, flush } = mountUi(RxIcon, { name: "check", size: 24, color: "red" });
    await flush();
    const icon = root() as HTMLElement;
    expect(icon.tagName).toBe("SPAN");
    expect(icon.classList.contains("rx-icon")).toBe(true);
    expect(icon.textContent).toBe("[check]");
    expect(icon.style.fontSize).toBe("24px");
    expect(icon.style.color).toBe("red");
  });

  it("keeps a CSS length as written and defaults to 1.25rem", async () => {
    const explicit = mountUi(RxIcon, { size: "2rem" });
    await explicit.flush();
    expect((explicit.root() as HTMLElement).style.fontSize).toBe("2rem");

    const fallback = mountUi(RxIcon, {});
    await fallback.flush();
    expect((fallback.root() as HTMLElement).style.fontSize).toBe("1.25rem");
    expect((fallback.root() as HTMLElement).textContent).toBe("[check]");
  });
});
