<div align="center">

<img src="https://raw.githubusercontent.com/MahmoudAbdalrhmanMohamed/resux/main/.github/assets/resux-logo.svg" alt="Resux" width="320">

**HTML-first web framework with a resumable runtime.** The server renders the page and saves the state it needs to continue; the browser downloads no JavaScript until an interaction asks for it.

[![npm version](https://img.shields.io/npm/v/resuxjs)](https://www.npmjs.com/package/resuxjs)
[![JavaScript before the first click](https://img.shields.io/badge/JS_before_the_first_click-0_B-2ea44f)](#the-proof)
[![JavaScript on the first click](https://img.shields.io/badge/first_click-53.2_kB-d97706)](#the-proof)
[![license](https://img.shields.io/npm/l/resuxjs)](https://github.com/MahmoudAbdalrhmanMohamed/resux/blob/main/LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/MahmoudAbdalrhmanMohamed/resux)](https://github.com/MahmoudAbdalrhmanMohamed/resux/stargazers)

[Live demo](https://resux-zero-js.vercel.app) · [Measure it in your browser](https://resux-js-proof.vercel.app/measure) · [Documentation](https://resux-docs.vercel.app) · [Changelog](https://github.com/MahmoudAbdalrhmanMohamed/resux/blob/main/CHANGELOG.md) · [npm](https://www.npmjs.com/package/resuxjs)

</div>

## The proof

![Network panel: a page with one click handler requests no JavaScript until the click](https://raw.githubusercontent.com/MahmoudAbdalrhmanMohamed/resux/main/.github/assets/network-first-load.png)

A page with one click handler, built with resuxjs 1.20.0 and loaded cold in Chrome 159 on 30 December 2026: **11.9 kB of HTML, 5.3 kB of it on the wire, and zero JavaScript requests**. Of that 11.9 kB, 6.3 kB is the inline resume bootstrap before compression, so the bootstrap's own raw bytes are larger than what the whole document costs on the wire. The click asks for three files, 53.2 kB in total, and the counter answers in the same moment. A page with no client work at all is served with no script element: 4.3 kB of HTML and nothing else.

Don't take the picture's word for it: [open the demo](https://resux-zero-js.vercel.app), press F12, open **Network**, filter it to **JS** and reload. Nothing arrives until you press the button. If you would rather read the numbers than the panel, [the measurement page](https://resux-js-proof.vercel.app/measure) reads the bytes in your own browser and prints what arrived and when.

## Compared to a hydration framework

|  | Resux | Next.js / Nuxt (hydration) |
| --- | --- | --- |
| Page with one click handler, on load | 11.9 kB of HTML, no JavaScript file | HTML plus the framework runtime and the page's component code |
| What runs on load | nothing until you interact | the framework boots and re-attaches the tree |
| The first click | 53.2 kB arrives, in that moment | nothing new; it was paid at load |
| A page with no client work | no script element at all | the runtime is still sent |

The trade is deliberate and visible: Resux pays on the interaction instead of on the load, so the click that first needs JavaScript waits for it. A page nobody touches never downloads it. Client work is priced and explicit: a Vue island on screen, lazy managed media, a teleport or a client plugin fetches the runtime at load, which is why the demo page above has none of them.

## Quick start

```sh
npx create-resuxjs@latest my-app && cd my-app && npm install && npm run dev
```

The smallest page, `pages/index.vue`:

```vue
<script setup lang="ts">
const count = ref(0)
</script>

<template>
  <h1>Count: {{ count }}</h1>
  <button @click="count++">Add one</button>
</template>
```

That page is rendered to HTML on the server. `ref` is not shipped, nothing is hydrated, and the browser downloads the runtime only when the button is pressed. Resux requires Node.js >= 22.19.0.

## How it works

- **The compiler splits the component.** A `.vue` file becomes HTML, the serializable state the page needs to continue, and a handler module that is fetched when its event fires, not before.
- **State travels in the document.** The handler that arrives later resumes against the values the server used, so the render never runs twice and there is no component tree to diff.
- **The bootstrap is inline and budgeted.** A page with deferred work carries one inline script that knows which events it can resume; its size is capped and checked in CI. The runtime chunk is requested only when one of those events happens.
- **Client work is explicit.** Vue islands are real Vue components inside their own boundary, and are the only place Vue runs. Everything else stays server-rendered until an interaction needs it.

## Roadmap

**Done:** resumable runtime and compiler on `.vue` files; resume-at-load, interaction and no-JavaScript boot modes; Vue islands with trigger control; first-party images, video, icons, fonts and i18n; Halal Core build scanning; deploy targets for Node, static and Vercel; both packages published to npm at 1.20.3.

**Next:** the Netlify deploy target fix (in review); lazy managed media should stop forcing the runtime at load; replaying input on islands that have not mounted yet; and the same measurement published for a Vue island page, so the cost of each boundary is documented rather than argued about.

## Contributing

Issues and pull requests are welcome: [open an issue](https://github.com/MahmoudAbdalrhmanMohamed/resux/issues). [AGENTS.md](https://github.com/MahmoudAbdalrhmanMohamed/resux/blob/main/AGENTS.md) states the rules a change has to follow, and `npm test` plus the browser checks in CI are the gate.

## See it running

**NŪN** is a ceramics studio storefront built with Resux: a shop, collections, product pages, a journal and a cart, served as HTML and resumed in the browser where an interaction needs it. It is a full application rather than a demonstration page, so it also shows what the framework costs when a page does need the runtime at load.

[![The NŪN storefront](https://raw.githubusercontent.com/MahmoudAbdalrhmanMohamed/resux/main/.github/assets/nun-storefront.png)](https://nun-studio.vercel.app)

- **Live storefront:** <https://nun-studio.vercel.app>
- **The measurement page:** <https://resux-js-proof.vercel.app/measure>
- **Documentation:** <https://resux-docs.vercel.app>

## Why Resux

Resux is centered on explicit runtime cost:

- server-render useful HTML first;
- preserve serializable state for resumability;
- load event-handler/client code on interaction instead of hydrating every normal component;
- use progressive client enhancements when server HTML can remain useful first;
- use Vue islands only when a widget genuinely needs a Vue component/runtime subtree;
- keep server-only, client-only, and progressive package boundaries explicit.

The documentation explains these boundaries in detail rather than describing Resux as a normal Vue SSR framework.

## Resume-First architecture

Resux uses a **Resume-First** startup model:

- server/static-only pages ship no Resux client JavaScript;
- event-only pages ship serialized state plus a small resume bootstrap and load the full runtime on the first matching interaction;
- client enhancements can defer runtime loading to visibility, interaction, idle time, page load, or manual activation;
- Vue islands remain explicit client boundaries and can opt into the same trigger model while preserving immediate mounting by default; a bundled server build renders each island to HTML and the browser hydrates it, `client-only` opts one out, and interaction islands keep their fallback children until activation;
- normal links keep native browser navigation before the application has a real reason to resume.

<details>
<summary>The bytes behind that claim, measured on a checkout and on an install</summary>

A page with no client work requests no JavaScript. A resumable page with no island requests no Vue, and fetches the Resux runtime only when the interaction happens; what it carries at load is the inline resume bootstrap, not a module. The client work that changes this is a resumable event handler, a deferred enhancement or island, lazy media, a teleport, client middleware, or a client plugin. A client plugin counts as client work on every page, because a plugin is code that runs when the app starts in the browser and the resume bootstrap cannot run it; a project that wants pages to stay script-free should keep that plugin server-only with a `.server.ts` name, or move the client work into the page that needs it. Client work is not free either: a teleport, or an image that needs a placeholder, a fallback or a custom threshold, pulls the runtime chunk and the media chunk at load - about 231 KB raw together on a default template build, 189,937 B and 40,946 B raw, 59,524 B and 9,409 B gzipped - while a plain `<ResuxImg>` with native lazy does not. `resux build` writes that chunk to `.output/public/__resux/chunks/runtime-client-*.mjs` with `.br` and `.gz` copies beside it, so you can measure it in your own output, and two builds are worth keeping apart. This tree builds 189,937 B on disk, 59,524 B gzipped and 51,455 B brotli, and a media chunk of 40,946 B raw, 9,409 B gzipped and 8,415 B brotli. An app installed from the published package - resuxjs 1.20.3, built on the Vite 8.4.6 an app install resolves and the Vue 3.5.48 it resolved at that release - put 189,937 B on disk, 59,524 B gzipped and 51,455 B brotli, with a media chunk of 40,946 B raw, 9,409 B gzipped and 8,415 B brotli; that is what installing 1.20.3 costs. The two rows are one build only at the release commit: a checkout of a tree that has moved on builds its own bytes, and an install of 1.20.3 keeps the bytes 1.20.3 shipped. Both are read from the chunk and the `.gz` and `.br` copies `resux build` writes beside it. `npm run test:perf` measures those bytes on every run of the browser job, on the packed framework in Chrome, and the Node version that builds the framework does not move them: at 1.19.1 the same checkout built under Node 22.24.0 and under Node 24.11.0 produced the same chunk byte for byte, and a framework built under 22 with the app built under 24 gave the same three numbers, so what moves these bytes is the Vite the app build resolves, not the Node that built the framework. Read the number off your own build. (Two size budgets read that chunk. `tests/headline-budgets.test.ts` measures the copy the compiler writes under `.resux/client/chunks`, which within one build is the same bytes as the deployed copy, and `npm run check:runtime-size` reads the deployed chunk in `.output/public/__resux/chunks` with the `.gz` and `.br` the build writes beside it.) An app install resolves its own Vite, and that moves these bytes in both directions: the 1.19.0 app build measured here came out 71 B larger raw than the checkout figure this paragraph used to carry, with gzip 140 B and brotli 64 B smaller. So read the number off your own build rather than treating it as a constant, because the minifier decides what it inlines and the Vite version the build resolves decides the minifier: a build run from a checkout of the framework resolves that checkout's Vite rather than the app's, so measure with the app's own `node_modules/.bin/resux`. The deployed server, `node .output/server/index.mjs`, and `resux start` both answer a browser that accepts brotli with the `.br` copy; a client that asks for no encoding gets the file itself. A page that carried no JavaScript now carries about 185 KiB on disk, and about 49 KiB over the wire when the server sends brotli. A static `<Transition>` alone does not: it sets no eager marker and adds no resumable work, so a page whose only client work is a transition still requests no JavaScript.

</details>

`full` is the exception to the resume-first startup: it ships two client plugins (`client-only.client.ts` and `package-enhancements.client.ts`), and a client plugin forces the runtime at load on every page, so `full` fetches the Resux runtime before the first interaction. Its island is visible-triggered and is not the cause. `default` and `minimal` fetch no JavaScript at load: `default`'s island is visible-triggered, so its Vue module downloads when the island scrolls into view, or at once if it is on screen, and `minimal` created without optional features downloads nothing until the first interaction. A `minimal` app created with `--features` inherits what those features add, and a feature that writes a client plugin (`package-compatibility` does) fetches the runtime at load. That holds while the island is off screen. A `visible` island fires as soon as it is in the viewport, including at load, so whether a starter fetches JavaScript at load depends on the window: in the default template the island starts below the fold on a phone-sized window (390 by 844) and nothing is requested at load, while a desktop-sized window (1280 by 800) has it on screen and requests the runtime and the island module then.

```vue
<VueIsland
  name="AnalyticsChart"
  trigger="visible"
  :props="{ range: '30d' }"
/>
```

The critical bootstrap is budgeted at 16,700 B raw and 5,280 B gzip, enforced on the inline script a page with deferred work actually serves; `npm run check:runtime-size` reports the current worst case at 16,603 B raw and 4,522 B gzip, which leaves 97 B of raw headroom. That is a tight cap on purpose: the next change that grows that script has to earn its bytes rather than inherit a comfortable number. The minified copy of the same script with its JSON data block beside it, 11,171 B raw and 4,970 B gzipped, is printed in the report and is not budgeted, because nobody downloads it. See [Resux Resume-First Architecture](https://github.com/MahmoudAbdalrhmanMohamed/resux/blob/main/docs/resume-first.md) for the execution model, performance rules, and the framework ideas Resux intentionally learns from Qwik, Astro, Angular, Nuxt, Next.js, and Svelte.

## Create an app

```sh
npx create-resuxjs@latest my-app
cd my-app
npm install
npm run dev
```

You can also scaffold through the framework CLI:

```sh
npx resuxjs@latest init my-app
```

`next` tracks every release: a stable release moves it to the same version as `latest`, a prerelease takes it ahead, and the publish job refuses any move that would lower it, so `next` is never older than `latest`. Read the live dist-tags, `npm view resuxjs dist-tags`, rather than this page.

Resux requires Node.js `>=22.19.0` (0.5 and newer). The 0.4 line runs on Node `>=20.19.0`.

Known issue in 0.4.0 (fixed in 0.5.0 by requiring Node >=22.19.0): with npm's `engine-strict` enabled, installing 0.4.0 on Node 20 fails with EBADENGINE, because `undici@^8` and `rollup-plugin-visualizer@7` need a newer Node. With default npm settings this is only a warning.

## A normal Resux component

```vue
<script setup lang="ts">
const count = ref(0)

function increment() {
  count.value++
}
</script>

<template>
  <button @click="increment">
    Count: {{ count }}
  </button>
</template>
```

The normal Resux path is compiled into server HTML, serialized state, and resumable event-handler modules. It is not automatically turned into a Vue-hydrated component.

## Main framework areas

The documentation site is the authoritative deep reference for:

- compiler and supported SFC/template syntax;
- SSR, resumability, state, handlers, and client navigation;
- pages, layouts, middleware, plugins, server routes, modules, hooks, and route rules;
- data fetching, runtime config, SEO/head APIs, error handling, and TypeScript;
- third-party package modes and progressive client enhancements;
- first-party images/video media primitives;
- optional UI, icon, font, i18n, and Vue-island features;
- CLI, inspection/check commands, deployment, security, testing, release flow, and Halal Core;
- public package exports and API references.

Start with the **Framework Tour**, then use the API/reference sections for exact contracts.

## Routing, Links, and View Transitions

Resux provides file-based routing under `pages/` with client route payload navigation, prefetching, and native browser **View Transitions API** support:

```vue
<template>
  <!-- Native browser view transition with ResuxLink -->
  <ResuxLink to="/dashboard" :view-transition="true">
    Dashboard
  </ResuxLink>
</template>
```

```ts
// resux.config.ts
export default defineResuxConfig({
  router: {
    // Enable browser View Transitions API globally
    viewTransition: true
  }
})
```

You can also control transitions programmatically with `navigateClient(to, { viewTransition: true })` from `resuxjs/runtime/router`, declare per-page metadata with `definePageMeta({ viewTransition: true })`, inspect support via `useViewTransition()`, or pair with speculative preloading (`<script type="speculationrules">`) for zero-latency, smoothly animated page swaps.

## Built-in Teleport and Transitions

Resux includes built-in resumable implementations of `<Teleport>` and `<Transition>` that work without full Vue runtime hydration:

- `<Teleport to="#modal-root" :disabled="false">` renders server HTML with boundary markers and resumes client DOM placement and reactive updates seamlessly.
- `<Transition name="fade">` applies standard CSS transition lifecycle classes (`fade-enter-active`, `fade-enter-from`, `fade-leave-to`, etc.) during client DOM and state swaps while honoring `prefers-reduced-motion`.

## First-party images and video

`ResuxImg`, `ResuxPicture`, and `ResuxVideo` are handled by the Resux renderer. They are **not** `resuxjs/ui` Vue components.

```vue
<ResuxImg
  src="/images/hero.jpg"
  alt="Product dashboard"
  width="1200"
  height="675"
  sizes="100vw"
  priority
/>
```

The media runtime supports responsive image candidates, image transformation URLs/providers, placeholders, lazy/priority behavior, preloads, picture sources, video loading strategies, and optional image/video transformation paths. Image transformation uses Sharp; video transformation uses FFmpeg when requested.

Deep reference: https://resux-docs.vercel.app/media/

## UI components (`resuxjs/ui`)

The UI package is optional and Vue-owned. Its public `Rx*` components (with matching `Resux*` aliases) belong inside a Vue island or another explicit Vue runtime boundary.

```vue
<script setup lang="ts">
import { ref } from 'vue'
import { RxButton, RxModal } from 'resuxjs/ui'

const open = ref(false)
</script>

<template>
  <RxButton @click="open = true">Open</RxButton>
  <RxModal v-model:open="open" title="Details">
    Vue-owned modal content
  </RxModal>
</template>
```

The package also exports `defineUiTokens()`, `isReducedMotion()`, `useAnimate()`, and the Vue directives `vAnime` / `vAnimate`.

Important current limits are documented per component. For example, component names do not imply unimplemented behavior: `RxReveal` currently animates on mount rather than viewport visibility, and `RxAutoAnimate` currently performs one mount animation rather than mutation-aware layout animation.

The simple controls are native elements or carry the ARIA they need: `RxButton`, `RxInput`, `RxTextarea`, `RxSelect` and `RxDatePicker` render native form controls, `RxAlert` is a `role="alert"` region, and `RxSwitch` is a native button with `role="switch"` and `aria-checked`. The complex widgets are not accessible widgets out of the box: `RxModal` is not a dialog (no `role`, no focus trap, no Escape) until you add that contract, and the tabs, accordion, popover, tooltip and dropdown add none of the ARIA or keyboard behaviour their pattern implies. The [UI accessibility limits](https://resux-docs.vercel.app/reference/limits#ui-components-and-accessibility) page lists what each one does not provide; read it before you ship a component as a dialog, a menu or a tab set.

Component catalog: https://resux-docs.vercel.app/components/

## Icons (`resuxjs/icons`)

The icons package provides a modular icon system with **Nuxt Icon parity**, compile-time SVG inlining, offline icon collection packages, and pure CSS mode:

```vue
<template>
  <!-- Auto-imported or explicit Icon component -->
  <Icon name="lucide:check" size="1.25rem" />
  <Icon name="ph:check-circle" mode="css" />
  <Icon name="custom:logo" />
</template>
```

Key features:
- **Compile-time inlining:** Known static icons are transformed directly into inlined `<svg>` markup during Vite compilation with 0 B runtime JavaScript.
- **Offline collections:** Bundles `@iconify-json/*` icon packages for offline/air-gapped rendering without external network calls.
- **CSS Mode:** Renders icons via CSS `mask` / `background` for ultra-lightweight, color-inheriting icons.
- **Custom Local SVGs:** Load custom SVG icons directly from your project's `./assets/icons` directory via `custom:*`.
- **Nuxt Icon Parity:** Drop-in syntax compatibility with standard collection prefixes and shortcuts.

Deep reference: https://resux-docs.vercel.app/icons/

## Fonts (`resuxjs/fonts`)

The first-party fonts module scans your app for the fonts it uses, self-hosts them, and adds Fontaine-based zero-CLS fallback metrics, semantic weight resolution and local family support:

```ts
export default defineResuxConfig({
  modules: [
    ['resuxjs/fonts', {
      autoScan: true, // Scan app CSS and templates for font-family declarations and self-host them
      families: [
        {
          name: 'Inter',
          weights: ['regular', 'bold'], // Semantic named weights or ranges
          fallbacks: ['Arial'], // Fontaine zero-CLS font metric overrides
          variable: '--font-inter',
        }
      ]
    }]
  ]
})
```

Key capabilities:
- **Scanning and self-hosting (`autoScan`):** the build reads `font-family` declarations in `assets/`, `app/`, `components/`, `layouts/`, `pages/` and `public/` (`.css` files and `.vue` files, including `<style>` blocks and inline `style` attributes), resolves each family through the configured providers (Google Fonts by default), downloads the files once into a cache, and writes them to `public/_resux/fonts` with `@font-face` rules in the page head. Both the dev server and the build serve those files from your origin, so the browser never requests the font from a third party. The scan runs during `npm install` too, because `prepare` runs `resux prepare`, so the first download is paid at install time and the build after it reads the cache.
- **A family that cannot be fetched fails the build:** the message names the family, the file and line that declare it, and the ways out: self-host it with `provider: 'local'` and `src`, add it to `scan.ignore`, or turn `autoScan` off. `scan.onError: 'warn'` builds anyway and keeps a runtime Google Fonts link for that family.
- **Left alone:** generic stacks (`sans-serif`, `system-ui`, …), operating-system fonts (`Segoe UI`, `Helvetica`, …), `var(--font-…)` values, families that already declare their own `@font-face` rules, and families you list in `families` or `scan.ignore`.
- **Cache:** downloads are cached in `node_modules/.cache/resux-fonts` (set `scan.cacheDir` to move it), so a rebuild reads the cache instead of the network. Delete that directory to force a fresh download.
- **Licences travel with the files:** every self-hosted family gets its licence text next to it as `public/_resux/fonts/<family>-LICENSE.txt`, fetched from the provider (Google Fonts publishes one per family in the google/fonts repository, including the copyright line). A provider that publishes no licence text gets a file naming the family, the provider and where its terms live, and the build says so. A licence the provider does publish but this build cannot find fails the build, naming the family, every path it tried and `scan.onLicenceMissing: 'warn'` as the way to ship without the text. `fonts.json` records the provider, the exact source URLs, the fetch time and the licence file for each family.
- **`public/_resux/fonts` is generated:** the starter templates scaffold with `public/_resux` in `.gitignore`, and `resux check` treats it as a required entry, so an app created before the scan existed gets a warning until `resux check --fix` appends it. Commit it deliberately if you want the files in the repository.
- **Zero-CLS Metric Overrides:** Integrates `fontaine` to calculate and emit `@font-face` fallback rules with `size-adjust`, `ascent-override`, and `descent-override` matching your primary font to eliminate Cumulative Layout Shift (CLS).
- **Semantic Named Weights:** Normalizes weights like `thin`, `light`, `regular`, `semibold`, `bold`, `black` to numeric values.
- **Variable Font Axes:** Support for variable font axis configurations (`axes: { wght: 700, wdth: 100 }`).
- **Provider Support:** Seamlessly supports Google Fonts, local self-hosted files, and custom font providers.

Scanning requests a variable weight range (`100 900`) for each discovered family and the `latin` subset; set `defaults.weights`, `defaults.styles` and `defaults.subsets` to change that, for example `subsets: ['latin', 'arabic']`.

Deep reference: https://resux-docs.vercel.app/fonts/

## i18n (`resuxjs/i18n`)

Internationalization is opt-in:

```ts
export default defineResuxConfig({
  modules: ['resuxjs/i18n'],
  i18n: {
    defaultLocale: 'en',
    fallbackLocale: 'en',
    strategy: 'prefix_except_default',
    locales: [
      { code: 'en', name: 'English', dir: 'ltr' },
      { code: 'ar', name: 'العربية', dir: 'rtl' }
    ],
    messages: {
      en: () => import('./locales/en.json'),
      ar: () => import('./locales/ar.json')
    }
  }
})
```

See the documentation for routing strategy, translation helpers, locale switching, and SEO/hreflang behavior.

## Public package entry points

Resux separates browser/runtime and build/server concerns through package exports, including:

```txt
resuxjs
resuxjs/runtime
resuxjs/reactivity
resuxjs/compiler
resuxjs/create
resuxjs/i18n
resuxjs/ui
resuxjs/icons
resuxjs/fonts
resuxjs/kit
resuxjs/core
resuxjs/halal
resuxjs/node
resuxjs/globals
```

Use the focused package entry point when it keeps server/compiler code out of client-facing code or makes an optional feature boundary explicit.

Package/API coverage: https://resux-docs.vercel.app/reference/coverage

## CLI

Common commands include:

```sh
resux init <project-dir>
resux dev <app-root>
resux build <app-root>
resux prepare <app-root>
resux preview <app-root>
resux start <app-root>
resux inspect <app-root>
resux check <app-root>
resux deploy <app-root>
```

Run `resux --help` and the CLI reference for the complete current options instead of relying on README snippets for every flag.

`resux dev` prints `[resux] compiling...` and then a completion line with how long it took for the first compile, and a completion line for every rebuild, so a request that waits behind a build is visible in the terminal instead of looking like a server that has stopped answering.

## Halal Core report signing

<details>
<summary>What the allow-unverifiable flag cannot override</summary>

`resux build` scans the project with Halal Core, and the scan report is signed so `start` can prove the build it serves
is the one that was scanned. A local build with no secret still completes: it writes a report with an unauthenticated
`sha256:` checksum and a warning, and `start` serves it with a warning that the report is not authenticated. A
deployment-target build is the exception: `resux build` fails when it resolves a deployment target and the secret is
missing, because a report served in production has to be signed, and the failure names the target and the secret. A
build made through the compiler API is not covered by that guard: it writes an unscanned marker, which `start` serves
with a warning unless report authentication is required. A build made with a secret refuses to boot under a `start`
that does not have the same one. A start that sets `RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT=true` is the one exception,
and it is narrow: it serves an artifact whose report carries an `hmac-sha256:` signature that process has no secret to
check, and it warns that nothing in the process can check it, so nothing can check that the verdict and date it
records are the ones the build wrote, and a report whose status was edited from blocked to allowed serves under the
flag too. The flag cannot override a requirement the build recorded: a build that required an authenticated report,
through `policy.halalAI.requireAuthenticated` or `RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED`, records that requirement
inside the signed report, and `start` refuses that artifact whatever the flag says. The flag cannot help either when
the start process is itself asked to require authentication, or when it holds a secret: it covers only the case where
no `RESUX_HALAL_REPORT_SIGNING_SECRET` is present at all. If authentication was turned on for the build, the serving
environment needs the same secret.

</details>

Set one secret of at least 32 characters, and set the same value for the build and for the server:

```sh
export RESUX_HALAL_REPORT_SIGNING_SECRET="$(openssl rand -hex 32)"
npm run build
npm run start
```

Keep it in the environment of both steps, not in the repository. See the [build-time scan scope](https://github.com/MahmoudAbdalrhmanMohamed/resux/blob/main/docs/halal-runtime.md#build-time-scan-scope) for what a passing report does and does not cover, or [Halal Core](https://resux-docs.vercel.app/guide/halal-core) for the policy keys and what the scan covers.

## Development

```sh
npm install
npm run typecheck
npm run build
npm test
npm run test:templates
```

For the repository's complete verification matrix, use the scripts defined in `package.json` and the GitHub Actions workflows. Release/package verification intentionally runs more checks than this introductory README lists.

Build-time dependencies are audited: `npm audit --omit=dev` on a fresh scaffold reads zero advisories, and the two nitro build chains that used to carry them are pinned in the scaffold's `overrides` block until upstream clears them (see `SECURITY.md`). None of that tooling is in the deployed `.output`.

## Documentation rule

The **source code, package exports, and tests are the source of truth**. The README is intentionally an introduction rather than a duplicate of the complete documentation site.

When a public API changes, update the implementation/tests and the relevant documentation together. Do not document a feature merely because a comparable framework has it.

## License

See [LICENSE](https://github.com/MahmoudAbdalrhmanMohamed/resux/blob/main/LICENSE).

## Author

Built by Mahmoud Abdelrahman, full-stack developer (Vue, Nuxt, Node, Nest.js). Open to freelance and full-time roles: [Portfolio](https://mahmoud-abdelrahman.vercel.app/) · [LinkedIn](https://www.linkedin.com/in/mahmoud-full-stack)
