// @vitest-environment happy-dom
//
// `unstyled` is documented on every primitive: "Omits Resux-generated classes while preserving your own
// attributes/classes." It is the prop a consumer reaches for when they want the component's behaviour and their own
// theme, so a component that keeps emitting an rx- class makes their stylesheet fight the package.
//
// The sweep is deliberate: the same claim is made in twenty-four docs pages, and a per-component test would let one
// page drift without anyone noticing.
import { afterEach, describe, expect, it } from "vitest";
import * as ui from "../src/ui/index.js";
import { classTokens, cleanupUi, mountUi } from "./helpers/ui-harness.js";

afterEach(cleanupUi);

type Case = { name: string; component: unknown; props?: Record<string, unknown> };

const cases: Case[] = [
  { name: "RxMotion", component: ui.RxMotion },
  { name: "RxReveal", component: ui.RxReveal },
  { name: "RxAutoAnimate", component: ui.RxAutoAnimate },
  { name: "RxButton", component: ui.RxButton },
  { name: "RxCard", component: ui.RxCard },
  { name: "RxBadge", component: ui.RxBadge },
  { name: "RxInput", component: ui.RxInput },
  { name: "RxSelect", component: ui.RxSelect, props: { options: ["One"] } },
  { name: "RxDatePicker", component: ui.RxDatePicker },
  { name: "RxPopover", component: ui.RxPopover, props: { open: true } },
  { name: "RxIcon", component: ui.RxIcon },
  { name: "RxAvatar", component: ui.RxAvatar },
  { name: "RxAlert", component: ui.RxAlert, props: { dismissible: true, title: "Title" } },
  { name: "RxAccordion", component: ui.RxAccordion, props: { open: true } },
  { name: "RxTooltip", component: ui.RxTooltip, props: { text: "Text" } },
  { name: "RxDropdown", component: ui.RxDropdown, props: { open: true, items: [{ label: "One" }] } },
  { name: "RxTabs", component: ui.RxTabs, props: { items: [{ label: "One", key: "one" }], modelValue: "one" } },
  { name: "RxTextarea", component: ui.RxTextarea },
  { name: "RxSwitch", component: ui.RxSwitch },
  { name: "RxSkeleton", component: ui.RxSkeleton },
  { name: "RxDivider", component: ui.RxDivider, props: { label: "or" } },
  { name: "RxKbd", component: ui.RxKbd },
  { name: "RxModal", component: ui.RxModal, props: { open: true, title: "Title" } },
  { name: "RxVerificationCode", component: ui.RxVerificationCode, props: { length: 4, modelValue: "12", status: "error" } }
];

describe("unstyled keeps the component's behaviour and drops every Resux class", () => {
  for (const entry of cases) {
    it(entry.name, async () => {
      const { root, flush } = mountUi(entry.component as never, { ...entry.props, unstyled: true }, {
        default: () => "content",
        trigger: () => "trigger"
      });
      await flush();
      const rootElement = root();
      expect(rootElement, `${entry.name} rendered nothing at all with unstyled`).not.toBeNull();
      const rxClasses = classTokens(rootElement as HTMLElement).filter((token) => token.startsWith("rx-"));
      expect(rxClasses, `${entry.name} kept Resux classes while unstyled`).toEqual([]);
    });
  }
});
