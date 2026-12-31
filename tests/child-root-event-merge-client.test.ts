import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "resuxjs/runtime";

// The browser path of the same defect: a component mounts with its parent's fallthrough listeners in hand, and when
// the child's root already listens for that event the parent's entries used to be dropped on the floor - and the
// parent's per-entry modifier list stayed behind on the root with no handler to spend it on. Both are merged here.

function extractFunction(source: string, name: string): string {
  const start = source.indexOf("function " + name + "(");
  if (start < 0) throw new Error("missing function " + name);
  let depth = 0;
  for (let index = source.indexOf("{", start); index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error("unbalanced function " + name);
}

const source = getClientRuntimeSource();
const injectAttrsIntoHtml = new Function(
  extractFunction(source, "escapeHtml") + "\n" +
  extractFunction(source, "escapeAttribute") + "\n" +
  extractFunction(source, "trimClientTrailingSemicolonAndSpace") + "\n" +
  extractFunction(source, "mergeClientRootEventAttrs") + "\n" +
  extractFunction(source, "injectAttrsIntoHtml") + "\nreturn injectAttrsIntoHtml;"
)() as (html: string, attrs: string[]) => string;

function inject(openTag: string, attrs: string[]): string {
  return injectAttrsIntoHtml(openTag + "</select>", attrs);
}

function attribute(html: string, name: string): string {
  const matches = html.match(new RegExp(name + '="[^"]*"', "g")) ?? [];
  expect(matches.length, "the root should carry exactly one " + name + ": " + matches.join(" | ")).toBe(1);
  return matches[0];
}

describe("client: a parent's handler merges into a root that already listens", () => {
  it("keeps the root's handler and appends the parent's, with both lists rebuilt", () => {
    const html = inject('<select id="city" data-rx-on-change="s1:m2:ownChange" data-rx-mod-change="stop"', [
      'data-rx-on-change="s1:m1:recalculate"',
      'data-rx-mod-change-each="prevent"'
    ]);
    const on = attribute(html, "data-rx-on-change");
    expect(on).toBe('data-rx-on-change="s1:m2:ownChange s1:m1:recalculate"');
    expect(attribute(html, "data-rx-mod-change-each")).toBe('data-rx-mod-change-each="stop|prevent"');
    expect(attribute(html, "data-rx-mod-change")).toBe('data-rx-mod-change="stop,prevent"');
  });

  it("merges the parent's entries even when its modifier list arrives first", () => {
    // The residue: the modifier list was kept and the handler attribute was not, so the root kept a list for a
    // handler that never ran.
    const html = inject('<select id="city" data-rx-on-change="s1:m2:ownChange"', [
      'data-rx-mod-change-each="prevent"',
      'data-rx-on-change="s1:m1:recalculate"'
    ]);
    expect(attribute(html, "data-rx-on-change")).toBe('data-rx-on-change="s1:m2:ownChange s1:m1:recalculate"');
    expect(attribute(html, "data-rx-mod-change-each")).toBe('data-rx-mod-change-each="|prevent"');
  });

  it("keeps the root's handler and both of the parent's", () => {
    const html = inject('<select id="city" data-rx-on-change="s1:m2:ownChange"', [
      'data-rx-on-change="s1:m1:recalculate s1:m1:log"',
      'data-rx-locals-change="[{&quot;a&quot;:1},{&quot;b&quot;:2}]"'
    ]);
    const on = attribute(html, "data-rx-on-change");
    expect(on).toContain("ownChange");
    expect(on).toContain("recalculate");
    expect(on).toContain("log");
    expect(on.indexOf("ownChange")).toBeLessThan(on.indexOf("recalculate"));
    expect(attribute(html, "data-rx-locals-change")).toBe('data-rx-locals-change="[{},{&quot;a&quot;:1},{&quot;b&quot;:2}]"');
  });

  it("keeps every entry's place when a side wrote no list of its own", () => {
    // The root listens twice with no modifiers, the parent once with ctrl: the dispatcher reads these lists by index,
    // so the parent's entry has to land third, not second.
    const html = inject('<select id="city" data-rx-on-change="s1:m2:ownChange s1:m2:ownLog"', [
      'data-rx-on-change="s1:m1:recalculate"',
      'data-rx-mod-change-each="ctrl"'
    ]);
    expect(attribute(html, "data-rx-on-change")).toBe('data-rx-on-change="s1:m2:ownChange s1:m2:ownLog s1:m1:recalculate"');
    expect(attribute(html, "data-rx-mod-change-each")).toBe('data-rx-mod-change-each="||ctrl"');
    // ctrl gates the entry that wrote it and is not an event-level modifier, so the bootstrap's attribute stays absent.
    expect(html).not.toMatch(/data-rx-mod-change="/);
  });

  it("leaves an event the root does not listen to alone", () => {
    const html = inject('<select id="city" data-rx-on-change="s1:m2:ownChange"', [
      'data-rx-on-input="s1:m1:recalculate"'
    ]);
    expect(attribute(html, "data-rx-on-change")).toBe('data-rx-on-change="s1:m2:ownChange"');
    expect(attribute(html, "data-rx-on-input")).toBe('data-rx-on-input="s1:m1:recalculate"');
  });
});
