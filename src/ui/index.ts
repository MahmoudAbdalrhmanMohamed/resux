import { defineComponent, h, mergeProps, onMounted, ref } from "vue/dist/vue.runtime.esm-bundler.js";
import type { ResuxModuleDefinition } from "../kit/index.js";
import { normalizeIconSize } from "../icons/constants.js";
import {
  RxVerificationCode,
  verificationCodeAnimationsDisabledStyles,
  verificationCodeStyles
} from "./verification-code.js";

export { RxVerificationCode } from "./verification-code.js";
export type { VerificationCodeMode, VerificationCodeStatus } from "./verification-code.js";

export interface ResuxUiModuleOptions {
  css?: string[];
  tokens?: Record<string, unknown>;
  defaultStyles?: boolean;
  animations?: {
    enabled?: boolean;
    defaultPreset?: string;
  };
}

export function defineUiTokens<T extends Record<string, unknown>>(tokens: T): T {
  return tokens;
}

export type AnimationPreset = "fade-up" | "fade-down" | "scale-in" | "slide-in-left" | "slide-in-right" | "pulse-glow" | "bounce-in";

export interface AnimateOptions {
  type?: AnimationPreset | string;
  duration?: number;
  delay?: number;
  easing?: string;
  fill?: FillMode;
}

export function isReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function useAnimate(
  target: { value: HTMLElement | null } | HTMLElement | null,
  options: AnimateOptions = {}
) {
  const element = target && "animate" in target && typeof target.animate === "function"
    ? target
    : target && "value" in target
      ? target.value
      : null;
  if (!element || typeof window === "undefined") return null;

  if (isReducedMotion()) return null;

  const type = options.type || "fade-up";
  const duration = options.duration ?? 400;
  const delay = options.delay ?? 0;
  const easing = options.easing || "cubic-bezier(0.16, 1, 0.3, 1)";

  let keyframes: Keyframe[] = [];

  switch (type) {
    case "fade-up":
      keyframes = [
        { opacity: 0, transform: "translate3d(0, 30px, 0)" },
        { opacity: 1, transform: "translate3d(0, 0, 0)" }
      ];
      break;
    case "fade-down":
      keyframes = [
        { opacity: 0, transform: "translate3d(0, -30px, 0)" },
        { opacity: 1, transform: "translate3d(0, 0, 0)" }
      ];
      break;
    case "scale-in":
      keyframes = [
        { opacity: 0, transform: "scale3d(0.92, 0.92, 1)" },
        { opacity: 1, transform: "scale3d(1, 1, 1)" }
      ];
      break;
    case "slide-in-left":
      keyframes = [
        { opacity: 0, transform: "translate3d(-40px, 0, 0)" },
        { opacity: 1, transform: "translate3d(0, 0, 0)" }
      ];
      break;
    case "slide-in-right":
      keyframes = [
        { opacity: 0, transform: "translate3d(40px, 0, 0)" },
        { opacity: 1, transform: "translate3d(0, 0, 0)" }
      ];
      break;
    case "pulse-glow":
      keyframes = [
        { transform: "scale(1)", boxShadow: "0 0 0 0 rgba(3, 200, 191, 0.4)" },
        { transform: "scale(1.03)", boxShadow: "0 0 20px 10px rgba(3, 200, 191, 0)" },
        { transform: "scale(1)", boxShadow: "0 0 0 0 rgba(3, 200, 191, 0)" }
      ];
      break;
    case "bounce-in":
      keyframes = [
        { opacity: 0, transform: "scale3d(0.3, 0.3, 0.3)" },
        { opacity: 0.9, transform: "scale3d(1.05, 1.05, 1.05)" },
        { opacity: 1, transform: "scale3d(1, 1, 1)" }
      ];
      break;
    default:
      keyframes = [
        { opacity: 0, transform: "translate3d(0, 20px, 0)" },
        { opacity: 1, transform: "translate3d(0, 0, 0)" }
      ];
  }

  if ("animate" in element && typeof element.animate === "function") {
    return element.animate(keyframes, {
      duration,
      delay,
      easing,
      fill: options.fill || "forwards"
    });
  }

  return null;
}

const animeDirectiveState = new WeakMap<HTMLElement, {
  observer?: IntersectionObserver;
  animation?: Animation;
}>();

export const vAnime = {
  mounted(el: HTMLElement, binding: { value?: string | AnimateOptions }) {
    if (typeof window === "undefined" || isReducedMotion()) return;

    const config: AnimateOptions =
      typeof binding.value === "string"
        ? { type: binding.value }
        : binding.value || { type: "fade-up" };
    const state: { observer?: IntersectionObserver; animation?: Animation } = {};
    animeDirectiveState.set(el, state);

    const triggerAnimation = () => {
      const animation = useAnimate(el, { ...config, fill: config.fill ?? "both" });
      if (animation) {
        state.animation = animation;
      }
    };

    if ("IntersectionObserver" in window) {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            triggerAnimation();
            observer.unobserve(el);
            state.observer = undefined;
          }
        },
        { rootMargin: "50px" }
      );
      state.observer = observer;
      observer.observe(el);
    } else {
      triggerAnimation();
    }
  },
  unmounted(el: HTMLElement) {
    const state = animeDirectiveState.get(el);
    state?.observer?.disconnect();
    state?.animation?.cancel();
    animeDirectiveState.delete(el);
  }
};

export const vAnimate = vAnime;

// --- UI & Motion Primitive Components ---

// The UI module documents `animations.defaultPreset` as the preset a motion primitive uses when it is not given one.
// It was written into public runtime config and read by nothing, so a configured preset appeared in the manifest and
// changed nothing. Components read it the way the icon component reads its module config: whichever runtime config the
// app exposes on the global.
function readUiDefaultPreset(): string | undefined {
  if (typeof globalThis === "undefined") {
    return undefined;
  }
  try {
    const g = globalThis as Record<string, any>;
    const runtimeHookConfig = typeof g.useRuntimeConfig === "function" ? g.useRuntimeConfig() : undefined;
    // The client runtime publishes the resolved runtime config as `__RESUX_APP__.$config`, and exposes a
    // `useRuntimeConfig` hook inside a setup context; a test or an embed may also set the config global directly.
    const candidates = [
      g.__RESUX_APP__?.$config,
      runtimeHookConfig,
      g.__RESUX__?.config,
      g.__RESUX_APP__?.config,
      g.__RESUX_RUNTIME_CONFIG__
    ];
    for (const candidate of candidates) {
      const preset = candidate?.public?.ui?.animations?.defaultPreset;
      if (typeof preset === "string" && preset.trim()) {
        return preset;
      }
    }
  } catch {
    // Outside a Resux runtime context there is no config to read.
  }
  return undefined;
}

function resolveAnimationPreset(explicit: unknown): string {
  if (typeof explicit === "string" && explicit.trim()) {
    return explicit;
  }
  return readUiDefaultPreset() ?? "fade-up";
}

export const RxMotion = defineComponent({
  name: "RxMotion",
  inheritAttrs: false,
  props: {
    tag: { type: String, default: "div" },
    preset: { type: String, default: undefined },
    duration: { type: Number, default: 400 },
    delay: { type: Number, default: 0 },
    easing: { type: String, default: "cubic-bezier(0.16, 1, 0.3, 1)" },
    unstyled: { type: Boolean, default: false }
  },
  setup(props, { slots, attrs }) {
    const elRef = ref<HTMLElement | null>(null);
    onMounted(() => {
      if (elRef.value && !props.unstyled && !isReducedMotion()) {
        useAnimate(elRef.value, {
          type: resolveAnimationPreset(props.preset),
          duration: props.duration,
          delay: props.delay,
          easing: props.easing
        });
      }
    });
    return () => h(props.tag, { ref: elRef, ...attrs }, slots.default ? slots.default() : []);
  }
});

export const RxReveal = defineComponent({
  name: "RxReveal",
  inheritAttrs: false,
  props: {
    preset: { type: String, default: undefined },
    duration: { type: Number, default: 400 },
    unstyled: { type: Boolean, default: false }
  },
  setup(props, { slots, attrs }) {
    const elRef = ref<HTMLElement | null>(null);
    onMounted(() => {
      if (elRef.value && !props.unstyled && !isReducedMotion()) {
        useAnimate(elRef.value, { type: resolveAnimationPreset(props.preset), duration: props.duration });
      }
    });
    return () => h("div", { ref: elRef, ...attrs }, slots.default ? slots.default() : []);
  }
});

export const RxAutoAnimate = defineComponent({
  name: "RxAutoAnimate",
  inheritAttrs: false,
  props: {
    duration: { type: Number, default: 300 },
    unstyled: { type: Boolean, default: false }
  },
  setup(props, { slots, attrs }) {
    const elRef = ref<HTMLElement | null>(null);
    onMounted(() => {
      if (elRef.value && !props.unstyled && !isReducedMotion()) {
        useAnimate(elRef.value, { type: "scale-in", duration: props.duration });
      }
    });
    return () => h("div", { ref: elRef, ...attrs }, slots.default ? slots.default() : []);
  }
});

export const RxButton = defineComponent({
  name: "RxButton",
  inheritAttrs: false,
  props: {
    variant: { type: String, default: "primary" },
    size: { type: String, default: "md" },
    type: { type: String, default: "button" },
    disabled: { type: Boolean, default: false },
    unstyled: { type: Boolean, default: false }
  },
  setup(props, { slots, attrs }) {
    return () => {
      const classes = props.unstyled
        ? (attrs.class || "")
        : ["rx-btn", `rx-btn-${props.variant}`, `rx-btn-${props.size}`, attrs.class].filter(Boolean).join(" ");
      return h("button", { ...attrs, type: props.type, disabled: props.disabled, class: classes }, slots.default ? slots.default() : []);
    };
  }
});

export const RxCard = defineComponent({
  name: "RxCard",
  inheritAttrs: false,
  props: {
    variant: { type: String, default: "default" },
    unstyled: { type: Boolean, default: false }
  },
  setup(props, { slots, attrs }) {
    return () => {
      const classes = props.unstyled
        ? (attrs.class || "")
        : ["rx-card", props.variant !== "default" ? `rx-card-${props.variant}` : "", attrs.class].filter(Boolean).join(" ");
      return h("div", { ...attrs, class: classes }, slots.default ? slots.default() : []);
    };
  }
});

export const RxBadge = defineComponent({
  name: "RxBadge",
  inheritAttrs: false,
  props: {
    variant: { type: String, default: "default" },
    unstyled: { type: Boolean, default: false }
  },
  setup(props, { slots, attrs }) {
    return () => {
      const classes = props.unstyled
        ? (attrs.class || "")
        : ["rx-badge", `rx-badge-${props.variant}`, attrs.class].filter(Boolean).join(" ");
      return h("span", { ...attrs, class: classes }, slots.default ? slots.default() : []);
    };
  }
});

export const RxInput = defineComponent({
  name: "RxInput",
  inheritAttrs: false,
  props: {
    modelValue: { type: [String, Number], default: "" },
    type: { type: String, default: "text" },
    placeholder: { type: String, default: "" },
    disabled: { type: Boolean, default: false },
    unstyled: { type: Boolean, default: false }
  },
  emits: ["update:modelValue"],
  setup(props, { emit, attrs }) {
    // The component's own listener runs before the consumer's so a listener passed on the tag sees the value the
    // user chose, the way a native input with v-model does. mergeProps calls handlers in argument order.
    return () => h("input", mergeProps({
      onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value)
    }, attrs, {
      type: props.type,
      value: props.modelValue,
      placeholder: props.placeholder,
      disabled: props.disabled,
      class: props.unstyled ? undefined : "rx-input"
    }));
  }
});

export const RxSelect = defineComponent({
  name: "RxSelect",
  inheritAttrs: false,
  props: {
    modelValue: { type: [String, Number], default: "" },
    options: {
      type: Array as () => Array<string | { label: string; value: string | number; disabled?: boolean }>,
      default: () => []
    },
    placeholder: { type: String, default: "Select an option" },
    disabled: { type: Boolean, default: false },
    unstyled: { type: Boolean, default: false }
  },
  emits: ["update:modelValue"],
  setup(props, { emit, attrs }) {
    return () => {
      const normalizedOptions = props.options.map((option) =>
        typeof option === "string" ? { label: option, value: option, disabled: false } : option
      );
      const { class: attrClass, style: attrStyle, ...controlAttrs } = attrs as Record<string, unknown>;
      const selectedIndex = normalizedOptions.findIndex((option) => Object.is(option.value, props.modelValue));
      const placeholderOffset = props.placeholder ? 1 : 0;
      const select = h("select", mergeProps({
        onChange: (event: Event) => {
          const optionIndex = (event.target as HTMLSelectElement).selectedIndex - placeholderOffset;
          const selected = normalizedOptions[optionIndex];
          if (selected) {
            emit("update:modelValue", selected.value);
          }
        }
      }, controlAttrs, {
        disabled: props.disabled,
        class: props.unstyled ? attrClass : "rx-select-native"
      }), [
        props.placeholder
          ? h("option", {
              value: "",
              disabled: true,
              hidden: selectedIndex >= 0,
              selected: selectedIndex < 0
            }, props.placeholder)
          : null,
        ...normalizedOptions.map((option, index) =>
          h("option", {
            value: String(option.value),
            disabled: option.disabled === true,
            selected: index === selectedIndex
          }, option.label)
        )
      ]);

      if (props.unstyled) {
        return select;
      }

      return h("div", {
        class: ["rx-select", attrClass].filter(Boolean),
        style: attrStyle,
        "data-disabled": props.disabled ? "true" : "false"
      }, [
        select,
        h("span", { class: "rx-select-arrow", "aria-hidden": "true" }, "▾")
      ]);
    };
  }
});

function formatDatePickerValue(value: string | Date): string {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString().split("T")[0] : "";
  }
  return String(value || "");
}

export const RxDatePicker = defineComponent({
  name: "RxDatePicker",
  inheritAttrs: false,
  props: {
    modelValue: { type: [String, Date], default: "" },
    placeholder: { type: String, default: "Select date" },
    disabled: { type: Boolean, default: false },
    unstyled: { type: Boolean, default: false }
  },
  emits: ["update:modelValue"],
  setup(props, { emit, attrs }) {
    return () => h("input", mergeProps({
      onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLInputElement).value)
    }, attrs, {
      type: "date",
      value: formatDatePickerValue(props.modelValue),
      placeholder: props.placeholder,
      disabled: props.disabled,
      class: props.unstyled ? undefined : ["rx-input", "rx-datepicker"]
    }));
  }
});

export const RxPopover = defineComponent({
  name: "RxPopover",
  inheritAttrs: false,
  props: {
    open: { type: Boolean, default: false },
    unstyled: { type: Boolean, default: false }
  },
  emits: ["update:open"],
  setup(props, { slots, emit, attrs }) {
    const toggle = () => emit("update:open", !props.open);
    return () => {
      // The default trigger is a native button: it is the only way into the content, and a div with a click handler
      // cannot be reached with the keyboard. A caller's own trigger is rendered as given, inside a div that carries
      // the click - wrapping it in our button produced <button><button> whenever the slot held one, and browsers split
      // nested buttons into two focusable controls with a hydration mismatch between them. The slot element is then
      // the thing the keyboard reaches, which is why the docs ask for an interactive element there.
      const trigger = slots.trigger
        ? h("div", {
            class: props.unstyled ? undefined : "rx-popover-trigger",
            onClick: toggle
          }, slots.trigger())
        : h("button", {
            type: "button",
            class: props.unstyled ? undefined : "rx-popover-trigger",
            onClick: toggle
          }, "Toggle");
      return h("div", mergeProps(attrs, { class: props.unstyled ? undefined : "rx-popover" }), [
        trigger,
        props.open
          ? h("div", { class: props.unstyled ? undefined : "rx-popover-content" }, slots.default ? slots.default() : [])
          : null
      ]);
    };
  }
});

export const RxIcon = defineComponent({
  name: "RxIcon",
  inheritAttrs: false,
  props: {
    name: { type: String, default: "check" },
    size: { type: [String, Number], default: "1.25rem" },
    color: { type: String, default: "currentColor" },
    unstyled: { type: Boolean, default: false }
  },
  setup(props, { attrs }) {
    return () => {
      return h("span", mergeProps(attrs, {
        class: props.unstyled ? undefined : "rx-icon",
        style: { fontSize: normalizeIconSize(props.size), color: props.color }
      }), `[${props.name}]`);
    };
  }
});

export const RxAvatar = defineComponent({
  name: "RxAvatar",
  inheritAttrs: false,
  props: {
    src: { type: String, default: "" },
    alt: { type: String, default: "Avatar" },
    size: { type: String, default: "md" },
    status: { type: String, default: "" },
    unstyled: { type: Boolean, default: false }
  },
  setup(props, { attrs }) {
    return () => {
      const classes = props.unstyled ? (attrs.class || "") : ["rx-avatar", `rx-avatar-${props.size}`, attrs.class].filter(Boolean).join(" ");
      const initials = props.alt ? props.alt.slice(0, 2).toUpperCase() : "RX";
      return h("div", { ...attrs, class: classes }, [
        props.src
          ? h("img", { src: props.src, alt: props.alt, class: props.unstyled ? "" : "rx-avatar-img" })
          : h("span", { class: props.unstyled ? "" : "rx-avatar-fallback" }, initials),
        props.status ? h("span", { class: props.unstyled ? "" : `rx-avatar-status rx-status-${props.status}` }) : null
      ]);
    };
  }
});

export const RxAlert = defineComponent({
  name: "RxAlert",
  inheritAttrs: false,
  props: {
    variant: { type: String, default: "info" },
    title: { type: String, default: "" },
    dismissible: { type: Boolean, default: false },
    unstyled: { type: Boolean, default: false }
  },
  emits: ["dismiss"],
  setup(props, { slots, emit, attrs }) {
    return () => {
      const classes = props.unstyled ? (attrs.class || "") : ["rx-alert", `rx-alert-${props.variant}`, attrs.class].filter(Boolean).join(" ");
      return h("div", { ...attrs, class: classes, role: "alert" }, [
        props.title ? h("div", { class: props.unstyled ? "" : "rx-alert-title" }, props.title) : null,
        h("div", { class: props.unstyled ? "" : "rx-alert-content" }, slots.default ? slots.default() : []),
        props.dismissible ? h("button", { type: "button", class: props.unstyled ? "" : "rx-alert-close", onClick: () => emit("dismiss") }, "×") : null
      ]);
    };
  }
});

export const RxAccordion = defineComponent({
  name: "RxAccordion",
  inheritAttrs: false,
  props: {
    title: { type: String, default: "Accordion Title" },
    open: { type: Boolean, default: false },
    unstyled: { type: Boolean, default: false }
  },
  setup(props, { slots, attrs }) {
    const isOpen = ref(props.open);
    const toggle = () => (isOpen.value = !isOpen.value);
    return () => {
      // `open` on the root is a documented styling hook: the docs say the open state adds it, and a consumer styling
      // `.rx-accordion.open` got nothing before this.
      const classes = props.unstyled
        ? (attrs.class || "")
        : ["rx-accordion", isOpen.value ? "open" : "", attrs.class].filter(Boolean).join(" ");
      return h("div", { ...attrs, class: classes }, [
        h("button", { type: "button", class: props.unstyled ? "" : "rx-accordion-header", onClick: toggle }, [
          h("span", props.title),
          h("span", isOpen.value ? "−" : "+")
        ]),
        isOpen.value ? h("div", { class: props.unstyled ? "" : "rx-accordion-body" }, slots.default ? slots.default() : []) : null
      ]);
    };
  }
});

export const RxTooltip = defineComponent({
  name: "RxTooltip",
  inheritAttrs: false,
  props: {
    text: { type: String, default: "" },
    placement: { type: String, default: "top" },
    unstyled: { type: Boolean, default: false }
  },
  setup(props, { slots, attrs }) {
    const visible = ref(false);
    return () => {
      return h("div", mergeProps(attrs, {
        class: props.unstyled ? undefined : "rx-tooltip-wrapper",
        onMouseenter: () => (visible.value = true),
        onMouseleave: () => (visible.value = false)
      }), [
        slots.default ? slots.default() : null,
        visible.value && props.text
          ? h("div", { class: props.unstyled ? undefined : `rx-tooltip rx-tooltip-${props.placement}` }, props.text)
          : null
      ]);
    };
  }
});

export const RxDropdown = defineComponent({
  name: "RxDropdown",
  inheritAttrs: false,
  props: {
    items: { type: Array as () => Array<{ label: string; action?: () => void }>, default: () => [] },
    open: { type: Boolean, default: false },
    unstyled: { type: Boolean, default: false }
  },
  emits: ["update:open"],
  setup(props, { slots, emit, attrs }) {
    const toggle = () => emit("update:open", !props.open);
    return () => {
      return h("div", mergeProps(attrs, { class: props.unstyled ? undefined : "rx-dropdown" }), [
        h("div", { class: props.unstyled ? undefined : "rx-dropdown-trigger", onClick: toggle }, slots.trigger ? slots.trigger() : [h("button", { type: "button" }, "Menu")]),
        props.open
          ? h("ul", { class: props.unstyled ? undefined : "rx-dropdown-menu" },
              props.items.map((item) =>
                h("li", {
                  class: props.unstyled ? "" : "rx-dropdown-item",
                  onClick: () => {
                    if (item.action) item.action();
                    emit("update:open", false);
                  }
                }, item.label)
              )
            )
          : null
      ]);
    };
  }
});

export const RxTabs = defineComponent({
  name: "RxTabs",
  inheritAttrs: false,
  props: {
    items: { type: Array as () => Array<{ label: string; key: string }>, default: () => [] },
    modelValue: { type: String, default: "" },
    unstyled: { type: Boolean, default: false }
  },
  emits: ["update:modelValue"],
  setup(props, { emit, attrs }) {
    return () => {
      const classes = props.unstyled ? (attrs.class || "") : ["rx-tabs", attrs.class].filter(Boolean).join(" ");
      return h("div", { ...attrs, class: classes }, [
        h("div", { class: props.unstyled ? "" : "rx-tabs-header" },
          props.items.map((item) =>
            h("button", {
              type: "button",
              class: [props.unstyled ? "" : "rx-tab-btn", item.key === props.modelValue ? "active" : ""].filter(Boolean).join(" "),
              onClick: () => emit("update:modelValue", item.key)
            }, item.label)
          )
        )
      ]);
    };
  }
});

export const RxTextarea = defineComponent({
  name: "RxTextarea",
  inheritAttrs: false,
  props: {
    modelValue: { type: String, default: "" },
    rows: { type: Number, default: 3 },
    placeholder: { type: String, default: "" },
    disabled: { type: Boolean, default: false },
    unstyled: { type: Boolean, default: false }
  },
  emits: ["update:modelValue"],
  setup(props, { emit, attrs }) {
    return () => h("textarea", mergeProps({
      onInput: (event: Event) => emit("update:modelValue", (event.target as HTMLTextAreaElement).value)
    }, attrs, {
      rows: props.rows,
      value: props.modelValue,
      placeholder: props.placeholder,
      disabled: props.disabled,
      class: props.unstyled ? undefined : ["rx-input", "rx-textarea"]
    }));
  }
});

export const RxSwitch = defineComponent({
  name: "RxSwitch",
  inheritAttrs: false,
  props: {
    modelValue: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
    unstyled: { type: Boolean, default: false }
  },
  emits: ["update:modelValue"],
  setup(props, { emit, attrs }) {
    const toggle = () => {
      if (!props.disabled) emit("update:modelValue", !props.modelValue);
    };
    return () => h("button", mergeProps({
      onClick: toggle
    }, attrs, {
      type: "button",
      role: "switch",
      "aria-checked": String(props.modelValue),
      "data-state": props.modelValue ? "checked" : "unchecked",
      disabled: props.disabled,
      class: props.unstyled ? undefined : ["rx-switch", props.modelValue ? "checked" : ""]
    }), [
      h("span", { class: props.unstyled ? undefined : "rx-switch-thumb", "aria-hidden": "true" })
    ]);
  }
});

export const RxSkeleton = defineComponent({
  name: "RxSkeleton",
  inheritAttrs: false,
  props: {
    width: { type: String, default: "100%" },
    height: { type: String, default: "1rem" },
    rounded: { type: String, default: "0.375rem" },
    unstyled: { type: Boolean, default: false }
  },
  setup(props, { attrs }) {
    return () => {
      return h("div", mergeProps(attrs, {
        class: props.unstyled ? undefined : "rx-skeleton",
        style: { width: props.width, height: props.height, borderRadius: props.rounded }
      }));
    };
  }
});

export const RxDivider = defineComponent({
  name: "RxDivider",
  inheritAttrs: false,
  props: {
    label: { type: String, default: "" },
    orientation: { type: String, default: "horizontal" },
    unstyled: { type: Boolean, default: false }
  },
  setup(props, { attrs }) {
    return () => {
      const classes = props.unstyled ? (attrs.class || "") : ["rx-divider", `rx-divider-${props.orientation}`, attrs.class].filter(Boolean).join(" ");
      return h("div", { ...attrs, class: classes }, [
        props.label ? h("span", { class: props.unstyled ? "" : "rx-divider-label" }, props.label) : null
      ]);
    };
  }
});

export const RxKbd = defineComponent({
  name: "RxKbd",
  inheritAttrs: false,
  props: {
    unstyled: { type: Boolean, default: false }
  },
  setup(props, { slots, attrs }) {
    return () => {
      const classes = props.unstyled ? (attrs.class || "") : ["rx-kbd", attrs.class].filter(Boolean).join(" ");
      return h("kbd", { ...attrs, class: classes }, slots.default ? slots.default() : []);
    };
  }
});

export const RxModal = defineComponent({
  name: "RxModal",
  inheritAttrs: false,
  props: {
    open: { type: Boolean, default: false },
    title: { type: String, default: "" },
    unstyled: { type: Boolean, default: false }
  },
  emits: ["update:open", "close"],
  setup(props, { slots, emit, attrs }) {
    const close = () => {
      emit("update:open", false);
      emit("close");
    };
    const stopAndKeepGoing = (e: Event) => e.stopPropagation();
    return () => {
      if (!props.open) return null;
      const backdropClasses = props.unstyled ? "" : "rx-modal-backdrop";
      const contentClasses = props.unstyled ? "" : "rx-modal-content";
      // A click inside the content must not reach the backdrop (which closes the
      // modal), but the consumer's own handler still runs, exactly once: the
      // content stops propagation and then calls it, so the backdrop never sees it.
      const { class: attrClass, onClick: attrClick, ...restAttrs } = attrs as Record<string, any>;
      return h("div", mergeProps(restAttrs, { class: [backdropClasses, attrClass], onClick: [close, attrClick] }), [
        h("div", { class: contentClasses, onClick: [stopAndKeepGoing, attrClick] }, [
          // The documented second way out. Without it the only control inside the dialog could not dismiss it, and on a
          // narrow screen the backdrop is a thin strip around the content.
          h("button", {
            type: "button",
            class: props.unstyled ? "" : "rx-modal-close",
            "aria-label": "Close",
            onClick: close
          }, "×"),
          props.title ? h("h3", { style: { marginTop: 0 } }, props.title) : null,
          slots.default ? slots.default() : null
        ])
      ]);
    };
  }
});

// --- Resux* Aliases ---
export const ResuxMotion = RxMotion;
export const ResuxReveal = RxReveal;
export const ResuxAutoAnimate = RxAutoAnimate;
export const ResuxButton = RxButton;
export const ResuxCard = RxCard;
export const ResuxBadge = RxBadge;
export const ResuxInput = RxInput;
export const ResuxSelect = RxSelect;
export const ResuxDatePicker = RxDatePicker;
export const ResuxPopover = RxPopover;
export const ResuxIcon = RxIcon;
export const ResuxAvatar = RxAvatar;
export const ResuxAlert = RxAlert;
export const ResuxAccordion = RxAccordion;
export const ResuxTooltip = RxTooltip;
export const ResuxDropdown = RxDropdown;
export const ResuxTabs = RxTabs;
export const ResuxTextarea = RxTextarea;
export const ResuxSwitch = RxSwitch;
export const ResuxSkeleton = RxSkeleton;
export const ResuxDivider = RxDivider;
export const ResuxKbd = RxKbd;
export const ResuxModal = RxModal;
export const ResuxVerificationCode = RxVerificationCode;

const uiStyles = `
@keyframes rxFadeUp {
  from { opacity: 0; transform: translate3d(0, 30px, 0); }
  to { opacity: 1; transform: translate3d(0, 0, 0); }
}
@keyframes rxScaleIn {
  from { opacity: 0; transform: scale3d(0.92, 0.92, 1); }
  to { opacity: 1; transform: scale3d(1, 1, 1); }
}
@keyframes rxPulseGlow {
  0% { transform: scale(1); box-shadow: 0 0 0 0 rgba(3, 200, 191, 0.4); }
  50% { transform: scale(1.03); box-shadow: 0 0 20px 10px rgba(3, 200, 191, 0); }
  100% { transform: scale(1); box-shadow: 0 0 0 0 rgba(3, 200, 191, 0); }
}
@keyframes rxShimmer {
  0% { background-position: -200% 0; }
  100% { background-position: 200% 0; }
}
.rx-animate-fade-up { animation: rxFadeUp 0.4s cubic-bezier(0.16, 1, 0.3, 1) forwards; }
.rx-animate-scale-in { animation: rxScaleIn 0.4s cubic-bezier(0.16, 1, 0.3, 1) forwards; }
.rx-animate-pulse { animation: rxPulseGlow 2s infinite; }
`;

const uiPrimitiveStyles = `
.rx-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.5rem 1rem;
  font-size: 0.875rem;
  font-weight: 500;
  border-radius: 0.375rem;
  cursor: pointer;
  transition: all 0.2s ease-in-out;
  border: 1px solid transparent;
}
.rx-btn-primary { background-color: #03c8bf; color: #0f172a; border-color: #03c8bf; }
.rx-btn-primary:hover { background-color: #02b3ab; }
.rx-btn-secondary { background-color: #334155; color: #f8fafc; border-color: #334155; }
.rx-btn-secondary:hover { background-color: #475569; }
.rx-btn-outline { background-color: transparent; color: #03c8bf; border-color: #03c8bf; }
.rx-btn-outline:hover { background-color: rgba(3, 200, 191, 0.1); }
.rx-btn-ghost { background-color: transparent; color: #cbd5e1; border-color: transparent; }
.rx-btn-ghost:hover { background-color: rgba(255, 255, 255, 0.08); }
.rx-btn-sm { padding: 0.25rem 0.625rem; font-size: 0.75rem; }
.rx-btn-md { padding: 0.5rem 1rem; font-size: 0.875rem; }
.rx-btn-lg { padding: 0.75rem 1.5rem; font-size: 1rem; }

.rx-card {
  background-color: #1e293b;
  border-radius: 0.5rem;
  padding: 1.25rem;
  border: 1px solid #334155;
  color: #f8fafc;
}
.rx-card-glass {
  background: rgba(30, 41, 59, 0.7);
  backdrop-filter: blur(12px);
  border: 1px solid rgba(255, 255, 255, 0.1);
}

.rx-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.125rem 0.5rem;
  border-radius: 9999px;
  font-size: 0.75rem;
  font-weight: 600;
}
.rx-badge-default { background-color: #334155; color: #e2e8f0; }
.rx-badge-success { background-color: rgba(16, 185, 129, 0.2); color: #34d399; }
.rx-badge-warning { background-color: rgba(245, 158, 11, 0.2); color: #fbbf24; }
.rx-badge-danger { background-color: rgba(239, 68, 68, 0.2); color: #f87171; }
.rx-badge-info { background-color: rgba(59, 130, 246, 0.2); color: #60a5fa; }

.rx-input,
.rx-select-native {
  width: 100%;
  min-height: 2.75rem;
  box-sizing: border-box;
  padding: 0.625rem 0.8rem;
  border-radius: 0.625rem;
  background: var(--rx-control-bg, #ffffff);
  border: 1px solid var(--rx-control-border, #cbd5e1);
  color: var(--rx-control-text, #0f172a);
  font: inherit;
  font-size: 0.9375rem;
  line-height: 1.4;
  outline: none;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
  transition: border-color 160ms ease, box-shadow 160ms ease, background-color 160ms ease;
}
.rx-input::placeholder {
  color: var(--rx-control-placeholder, #94a3b8);
  opacity: 1;
}
.rx-input:hover:not(:disabled):not([readonly]),
.rx-select:not([data-disabled="true"]):hover .rx-select-native {
  border-color: var(--rx-control-border-hover, #94a3b8);
}
.rx-input:focus,
.rx-input:focus-visible,
.rx-select-native:focus,
.rx-select-native:focus-visible {
  border-color: var(--rx-control-accent, #03c8bf);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rx-control-accent, #03c8bf) 18%, transparent);
}
.rx-input[aria-invalid="true"],
.rx-select-native[aria-invalid="true"] {
  border-color: var(--rx-control-danger, #dc2626);
}
.rx-input[aria-invalid="true"]:focus,
.rx-select-native[aria-invalid="true"]:focus {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rx-control-danger, #dc2626) 15%, transparent);
}
.rx-input:disabled,
.rx-select[data-disabled="true"] .rx-select-native {
  cursor: not-allowed;
  opacity: 0.62;
  background: var(--rx-control-disabled-bg, #f8fafc);
}
.rx-input[readonly] {
  background: var(--rx-control-readonly-bg, #f8fafc);
}
.rx-textarea {
  min-height: 7rem;
  resize: vertical;
}
.rx-select {
  position: relative;
  width: 100%;
}
.rx-select-native {
  appearance: none;
  padding-inline-end: 2.5rem;
  cursor: pointer;
}
.rx-select-arrow {
  position: absolute;
  inset-inline-end: 0.85rem;
  top: 50%;
  transform: translateY(-50%);
  color: var(--rx-control-muted, #64748b);
  pointer-events: none;
  line-height: 1;
  transition: transform 160ms ease, color 160ms ease;
}
.rx-select:focus-within .rx-select-arrow {
  color: var(--rx-control-accent, #03c8bf);
}

.rx-avatar {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  background-color: #334155;
  color: #f8fafc;
  font-weight: 600;
  overflow: hidden;
}
.rx-avatar-sm { width: 2rem; height: 2rem; font-size: 0.75rem; }
.rx-avatar-md { width: 2.5rem; height: 2.5rem; font-size: 0.875rem; }
.rx-avatar-lg { width: 3.5rem; height: 3.5rem; font-size: 1.125rem; }
.rx-avatar-img { width: 100%; height: 100%; object-fit: cover; }
.rx-avatar-status {
  position: absolute;
  bottom: 0; right: 0;
  width: 0.625rem; height: 0.625rem;
  border-radius: 9999px;
  border: 2px solid #0f172a;
}
.rx-status-online { background-color: #10b981; }
.rx-status-offline { background-color: #64748b; }

.rx-alert {
  padding: 0.875rem 1rem;
  border-radius: 0.375rem;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  position: relative;
}
.rx-alert-info { background-color: rgba(59, 130, 246, 0.15); border: 1px solid rgba(59, 130, 246, 0.3); color: #93c5fd; }
.rx-alert-success { background-color: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.3); color: #6ee7b7; }
.rx-alert-warning { background-color: rgba(245, 158, 11, 0.15); border: 1px solid rgba(245, 158, 11, 0.3); color: #fde047; }
.rx-alert-danger { background-color: rgba(239, 68, 68, 0.15); border: 1px solid rgba(239, 68, 68, 0.3); color: #fca5a5; }
.rx-alert-title { font-weight: 600; font-size: 0.9375rem; }

.rx-accordion {
  border: 1px solid #334155;
  border-radius: 0.375rem;
  overflow: hidden;
}
.rx-accordion-header {
  width: 100%;
  padding: 0.75rem 1rem;
  background-color: #1e293b;
  color: #f8fafc;
  display: flex;
  justify-content: space-between;
  align-items: center;
  border: none;
  cursor: pointer;
}
.rx-accordion-body {
  padding: 1rem;
  background-color: #0f172a;
  color: #cbd5e1;
}

.rx-switch {
  position: relative;
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  width: 3rem;
  height: 1.75rem;
  box-sizing: border-box;
  padding: 0.1875rem;
  border: 1px solid var(--rx-switch-border, #cbd5e1);
  border-radius: 9999px;
  background: var(--rx-switch-off, #e2e8f0);
  cursor: pointer;
  outline: none;
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.08);
  transition: background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
}
.rx-switch:hover:not(:disabled) {
  border-color: var(--rx-switch-border-hover, #94a3b8);
}
.rx-switch:focus-visible {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rx-switch-accent, #03c8bf) 20%, transparent);
}
.rx-switch.checked {
  background: var(--rx-switch-accent, #03c8bf);
  border-color: var(--rx-switch-accent, #03c8bf);
}
.rx-switch:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
.rx-switch-thumb {
  display: block;
  width: 1.25rem;
  height: 1.25rem;
  border-radius: 9999px;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.28);
  transform: translate3d(0, 0, 0);
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.rx-switch.checked .rx-switch-thumb {
  transform: translate3d(1.25rem, 0, 0);
}
[dir="rtl"] .rx-switch.checked .rx-switch-thumb {
  transform: translate3d(-1.25rem, 0, 0);
}

.rx-skeleton {
  background: linear-gradient(90deg, #1e293b 25%, #334155 50%, #1e293b 75%);
  background-size: 200% 100%;
  animation: rxShimmer 1.5s infinite;
}

.rx-kbd {
  display: inline-block;
  padding: 0.125rem 0.375rem;
  font-size: 0.75rem;
  font-family: monospace;
  background-color: #1e293b;
  border: 1px solid #475569;
  border-radius: 0.25rem;
  color: #e2e8f0;
}

.rx-divider {
  display: flex;
  align-items: center;
  margin: 1rem 0;
}
.rx-divider-horizontal { border-bottom: 1px solid #334155; width: 100%; }
.rx-divider-label { padding: 0 0.5rem; color: #94a3b8; font-size: 0.75rem; }

.rx-modal-backdrop {
  position: fixed;
  top: 0; left: 0; right: 0; bottom: 0;
  background-color: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}
.rx-modal-content {
  background-color: #1e293b;
  border-radius: 0.5rem;
  padding: 1.5rem;
  max-width: 500px;
  width: 90%;
  border: 1px solid #334155;
  color: #f8fafc;
}
`;

const resuxUiModule = {
  defaults: {
    css: [],
    tokens: {},
    defaultStyles: true,
    animations: {
      enabled: true,
      defaultPreset: "fade-up"
    }
  },
  setup(options, resux) {
    const css = Array.isArray(options.css) ? options.css : [];
    for (const href of css) {
      if (typeof href === "string" && href.trim()) {
        resux.addCss(href);
      }
    }

    const stylesToInject: string[] = [];
    if (options.animations?.enabled !== false) {
      stylesToInject.push(uiStyles);
    }
    if (options.defaultStyles !== false) {
      stylesToInject.push(`${uiPrimitiveStyles}\n${verificationCodeStyles}`);
      if (options.animations?.enabled === false) {
        stylesToInject.push(verificationCodeAnimationsDisabledStyles);
      }
    }

    if (stylesToInject.length > 0) {
      resux.addHead({
        style: stylesToInject.map((css, index) => ({
          id: `resux-ui-${index}`,
          css,
          children: css
        }))
      });
    }

    resux.extendRuntimeConfig({
      public: {
        ui: {
          tokens: options.tokens && typeof options.tokens === "object" ? options.tokens : {},
          defaultStyles: options.defaultStyles !== false,
          animations: {
            enabled: options.animations?.enabled !== false,
            defaultPreset: options.animations?.defaultPreset || "fade-up"
          }
        }
      }
    });
  }
} satisfies ResuxModuleDefinition<ResuxUiModuleOptions>;

export default resuxUiModule;
