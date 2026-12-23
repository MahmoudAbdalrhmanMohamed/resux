# Investigation: Layouts in Subdirectories

**Date:** 2026-12-23  
**Branch:** `investigate/nested-layouts`  
**Status:** Investigation only. No behaviour change, no decision.  

---

# Nested layouts: what happens today, and what each option costs

Investigation only. Nothing here is implemented, and nothing here decides the question: whether Resux supports
layouts in subdirectories is a product decision, so this records the measured behaviour and prices the options.

## What the code does

- Discovery is recursive. `discoverVueFiles` walks every directory under `layouts/` (and `app/layouts/`), and the
  results are sorted, so `layouts/admin/dash.vue` is compiled like any other layout.
- Naming throws the directory away. `layoutNameFromFile` is `kebabCase(path.basename(file, ".vue"))`, so
  `layouts/admin/dash.vue` and `layouts/dash.vue` are both named `dash`. There is no comment or test stating why;
  components do the opposite (`inferComponentName` walks the segments, so `components/admin/dash.vue` is
  `AdminDash`), so the two conventions disagree.
- The renderer flattens again. `normalizeLayoutName` replaces every run of non-alphanumerics with `-`, so a name
  containing a slash becomes a name containing a dash.
- A name that resolves to nothing is silent. `renderLayout` falls back to rendering the page's slot, and it falls
  back to the slot rather than to `default`, so a page whose layout is missing renders with no layout at all.

## Measured behaviour

Three throwaway projects, each built and served from the current main (`17078146`) with the framework built from
that same commit, one page each, `app.vue` = `<ResuxLayout><ResuxPage /></ResuxLayout>`.

| Fixture | `definePageMeta` | Build | Served HTML |
| --- | --- | --- | --- |
| `layouts/admin/dash.vue` (marker `data-layout="dash"`), `layouts/default.vue` | `{ layout: "dash" }` | green | `<span data-rx-layout="dash"><div data-layout="dash">…` - **the nested layout is applied** |
| `layouts/admin/dash.vue`, `layouts/default.vue` | `{ layout: "admin/dash" }` | green | `<span data-rx-layout="admin-dash"><span data-rx-page>…` - **no layout, and no fallback to `default`** |
| `layouts/dash.vue` (marker `top`), `layouts/admin/dash.vue` (marker `nested`) | `{ layout: "dash" }` | green, no warning | the generated map is `{"dash": m0, "dash": m1}` and `top` renders - **the nested file is unreachable** |

An earlier report that the first row rendered bare did not reproduce: it was a fixture bug, a marker id that did not
match the one it asserted on. Nesting a layout under a subdirectory and addressing it by its basename works.

The two silent shapes are the second and third rows. The second is the one that fails today: a name with a slash
resolves to nothing, and `renderLayout` falls back to the page's slot rather than to `default`, so the page renders
with no layout at all. #1027's unknown-name gate refuses that name at build time, which turns it from a silent bare
page into a build error naming the layouts that do exist.

## The defect that reproduces

Two layouts with the same basename collide, and the collision happens at map construction: the generated layout map
carries the key twice (`"dash": m0, "dash": m1`), JavaScript keeps the last one, and discovery order is sorted, so
`layouts/admin/dash.vue` loses to `layouts/dash.vue`. Nothing warns afterwards, because by the time anything reads
the map there is only one entry. The losing file is still compiled and still counted in the manifest, and the
unknown-name gate accepts `dash` because a layout by that name does exist. The author gets a page with the wrong
layout, or none, and every signal says the build is fine.

`layoutNameFromFile` collapses to a basename, so the duplicate is visible at exactly the point the map is built, which
makes a build error naming both files cheap and exact.

## Options, with what each costs

### A. Address a layout by its path: `layout: "admin/dash"`

Naming becomes the path under `layouts/` without the extension, kebab-cased per segment; `layouts/admin/dash.vue`
is `admin/dash` and `layouts/dash.vue` stays `dash`.

- Code: `layoutNameFromFile` (one line), `normalizeLayoutName` must stop rewriting `/` to `-`, and the gate already
  uses `layoutNameFromFile`, so it follows automatically.
- Kills the collision by construction: paths are unique, so two files can never share a name.
- Cost: a new naming rule in the docs, and every place that treats a layout name as a token has to accept `/` -
  the `data-rx-layout` attribute, the client payload keys, and any module that reads layout names. All of those are
  internal today, so the risk is bounded but not zero.
- Nothing breaks in existing projects: `layout: "dash"` for `layouts/admin/dash.vue` renders correctly today, and
  it would stop resolving under this option, which is the one migration cost. A build error naming the new form
  covers it, because a name that resolves to nothing is exactly what the new gate refuses.

### B. Keep the flat namespace, document it, and refuse collisions

The rule becomes: a layout's name is its filename, subdirectories are filing only, and two files with the same
filename are a build error.

- Code: a duplicate-name check next to the existing gate (about ten lines), plus a docs line.
- No new naming semantics, no risk to the client payload, no migration.
- Cost: it decides by omission that nested layouts are not addressable, which is a smaller version of the same
  product decision, and it does not stop someone filing `admin/dash.vue` expecting `admin/dash` to work. The gate
  message would have to say the rule out loud, e.g. list names and their files.

### C. Refuse layouts in subdirectories

Discovery stops descending, and a `.vue` file under a subdirectory of `layouts/` is a build error naming it.

- Code: the smallest of the three, a filter in discovery plus a message.
- Cost: it removes a shape that works today. Anyone with `layouts/admin/dash.vue` and `layout: "dash"` has a
  rendering page, and this turns their build red. It also puts layouts against components, which do use
  subdirectories in their names.

## Recommendation

The collision is the defect to fix, and it is a build error: when two layouts resolve to the same name, stop the
build and name both files, the way the unknown-name gate names the names that do exist. It decides nothing about
nesting, it costs a few lines beside `layoutNameFromFile`, and it is correct under every option above.

Whether layouts nest is a separate, semantic decision, and this document does not take it.
