// Mounting helpers for the component behaviour tests in tests/ui-behaviour-*.test.ts.
//
// Every one of those tests mounts the real component from src/ui with real DOM events, because the thing being
// pinned is what a user sees happen: a button that submits a form, an alert that stays on screen until its parent
// removes it, a popover that cannot be opened from the keyboard. An assertion on the rendered attributes of a
// component that never runs says nothing about any of that.
import { createApp, defineComponent, h, nextTick, reactive, type Component } from "vue";

const mounted: Array<() => void> = [];

/** Unmounts everything mounted through `mountUi` and clears the document. Call it from an afterEach. */
export function cleanupUi(): void {
  while (mounted.length) mounted.pop()?.();
  document.body.innerHTML = "";
}

export type UiMount = {
  /** The element the component was mounted into. */
  container: HTMLElement;
  /** The component's root element, or null when the component rendered nothing. */
  root: () => HTMLElement | null;
  /** Resolves after Vue has flushed the render caused by the last event. */
  flush: () => Promise<void>;
  /** Updates the props the component was mounted with, the way a parent re-render does. */
  setProps: (next: Record<string, unknown>) => Promise<void>;
};

/**
 * Mounts `component` with `props` and optional slot content, inside a `host` element so tests can also check what a
 * surrounding form or container sees. Returns handles for reading the DOM and driving it.
 */
export function mountUi(
  component: Component,
  props: Record<string, unknown> = {},
  slots: Record<string, () => unknown> = {},
  host?: (child: HTMLElement) => HTMLElement
): UiMount {
  const container = document.createElement("div");
  document.body.appendChild(container);
  // Reactive, so setProps re-renders the way a parent update does. A plain object would change the DOM only by luck.
  const current = reactive<Record<string, unknown>>({ ...props });
  const app = createApp(defineComponent({
    setup() {
      return () => h(component as never, current, slots as never);
    }
  }));
  const target = host ? host(container) : container;
  app.mount(target);
  mounted.push(() => app.unmount());
  return {
    container,
    root: () => container.firstElementChild as HTMLElement | null,
    flush: () => nextTick(),
    async setProps(next) {
      for (const key of Object.keys(current)) delete current[key];
      Object.assign(current, next);
      await nextTick();
    }
  };
}

/** Dispatches a real click on `element`, the way a pointer does. */
export function click(element: Element | null): void {
  if (!element) throw new Error("click() needs an element");
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

/** Sets an input-like element's value and fires the event the browser fires for it. */
export function type(element: Element | null, value: string, event: "input" | "change" = "input"): void {
  if (!element) throw new Error("type() needs an element");
  (element as HTMLInputElement).value = value;
  element.dispatchEvent(new Event(event, { bubbles: true }));
}

/** Fires a pointer event of `type` at `element`. */
export function pointer(element: Element | null, type: "mouseenter" | "mouseleave"): void {
  if (!element) throw new Error("pointer() needs an element");
  element.dispatchEvent(new MouseEvent(type, { bubbles: false }));
}

/** Every distinct class token carried by any element in `root`. */
export function classTokens(root: ParentNode): string[] {
  const tokens = new Set<string>();
  for (const element of Array.from(root.querySelectorAll("*"))) {
    for (const token of (element.getAttribute("class") ?? "").split(/\s+/)) {
      if (token) tokens.add(token);
    }
  }
  return Array.from(tokens);
}

/** Records the Web Animations calls a mount makes, and puts the platform back afterwards. */
export function stubAnimate(): {
  calls: Array<{ element: Element; keyframes: unknown; options: Record<string, unknown> }>;
  restore: () => void;
} {
  const calls: Array<{ element: Element; keyframes: unknown; options: Record<string, unknown> }> = [];
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    writable: true,
    value: function animate(this: Element, keyframes: unknown, options: Record<string, unknown>) {
      calls.push({ element: this, keyframes, options });
      return { cancel() {}, finish() {}, finished: Promise.resolve() };
    }
  });
  return {
    calls,
    restore: () => {
      if (original) Object.defineProperty(HTMLElement.prototype, "animate", original);
      else delete (HTMLElement.prototype as { animate?: unknown }).animate;
    }
  };
}

/** Makes `prefers-reduced-motion: reduce` match (or stop matching) for the duration of `body`. */
export async function withReducedMotion<T>(matches: boolean, body: () => Promise<T> | T): Promise<T> {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: matches && query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false
  })) as typeof window.matchMedia;
  try {
    return await body();
  } finally {
    window.matchMedia = original;
  }
}
