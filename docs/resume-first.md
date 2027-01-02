# Resux Resume-First Architecture

**Resume-First** is the Resux execution strategy for making server-rendered HTML useful before the browser downloads the full framework runtime.

The goal is not to reproduce another framework's API. Resux combines proven ideas around resumability, islands, deferred activation, server/client boundaries, streaming, compiler-driven output, and intent prefetching while keeping its own resumable SFC model.

## The startup rule

The initial page should pay only for client work that is actually required.

Resux classifies each server-rendered document into one of three boot paths:

| Mode | Initial browser work | Use case |
| --- | --- | --- |
| `none` | No Resux payload assignment and no Resux runtime script | Static/server-only HTML |
| `interaction` | Serialized state plus the tiny Resume-First bootstrap | Resumable events or deferred client work |
| `eager` | Full browser runtime | Client work that must start immediately |

Normal links are not a reason to boot the framework. A same-origin link click is held only when something is already coming for it. On an `eager` page that is every same-origin link, because the runtime is already on its way. On an `interaction` page it is a link that carries a handler which has to run before the navigation; every other link is the browser's own navigation, including a link a click modifier was aimed at (a new tab, a download) and a link that names its own `target`. A held click is handed to the runtime when it registers, and it is never swallowed: each mode releases it to the browser at once when the page is marked failed, and at the latest 3 s after the click on an `eager` page (where the runtime is already downloading) or 5 s on an `interaction` page (where the download starts at the click). A held click is dropped rather than navigated if another listener cancels it, if the handler cancels it, if the link's own modifiers ask for no navigation, or if a same-document navigation supersedes it while it waits. A click the router declines after the hold - a hash-only href, a path the router does not own - goes back to the browser at the anchor's href rather than disappearing. Measured on the inline script a page serves, from `main`: the hold adds 1,257 B raw and 454 B gzip on an `eager` page (331 B to 1,588 B raw, 235 B to 689 B gzip), and the release with its guards adds 607 B raw and 97 B gzip on an `interaction` page (14,933 B to 15,540 B raw, 4,122 B to 4,219 B gzip). The `interaction` bootstrap is pinned by hash, so a strict Content-Security-Policy recomputes that hash on upgrade. A `none` page carries neither script and is unchanged.

### The payload block

A page in `interaction` or `eager` mode carries its state in one JSON block, `<script type="application/json" id="__rx_payload">`: the route's scopes and their async data, page meta, the island CSS the page needs, the media player's CSS when the page renders video, and the error object on an error page. A static build marks the block with `data-static`, so whatever reads it back knows the state came from a build rather than a request. The bootstrap's own parameters travel separately, in `#__rxb`. Those two elements are the contract: a project that proxies the HTML, rewrites it, or writes its own Content-Security-Policy can rely on the ids and the flags rather than on the shape of the rest of the document.

## Zero-JS first

A page that contains no resumable events, pending client work, client plugins/middleware, islands, enhancements, or managed media must remain a real zero-JavaScript Resux page.

This is an invariant, not a special rendering mode.

A page with no client work requests no JavaScript. A resumable page with no island requests no Vue, and fetches the Resux runtime only when the interaction happens; what it carries at load is the inline resume bootstrap, not a module. The client work that changes this is a resumable event handler, a deferred enhancement or island, lazy media, a teleport, client middleware, or a client plugin. A client plugin counts as client work on every page, because a plugin is code that runs when the app starts in the browser and the resume bootstrap cannot run it; a project that wants pages to stay script-free should keep that plugin server-only with a `.server.ts` name, or move the client work into the page that needs it. That holds while the island is off screen. A `visible` island fires as soon as it is in the viewport, including at load, so whether a starter fetches JavaScript at load depends on the window: in the default template the island starts below the fold on a phone-sized window (390 by 844) and nothing is requested at load, while a desktop-sized window (1280 by 800) has it on screen and requests the runtime and the island module then.

Do not add the full client runtime merely to provide:

- client-side navigation;
- prefetching;
- lifecycle bookkeeping;
- framework-global initialization that a static page does not need.

Those capabilities become available after the document has a legitimate reason to resume.

## Resumable events

For event-driven Resux components, the server emits:

- useful HTML;
- serialized scope/state data;
- module identifiers;
- `data-rx-on-*` event metadata.

The Resume-First bootstrap registers only event types that are present in the rendered document. On the first matching interaction it:

1. preserves synchronous event semantics such as `prevent`, `stop`, `self`, keyboard/system modifiers, and mouse-button modifiers;
2. imports the full browser runtime once;
3. hands the original event to the normal Resux delegated-event dispatcher;
4. resumes the serialized scope and lazily imports the relevant component/handler module.

A failed runtime import must remain retryable.

## Deferred client work

Client enhancements can already declare a trigger. Resume-First makes that trigger meaningful before the main runtime has loaded.

Supported bootstrap triggers are:

- `visible`;
- `interaction`;
- `idle`;
- `page-load`;
- `manual`;
- `immediate`.

`immediate` is intentionally eager. The other triggers can keep the full runtime off the critical initial execution path.

A target whose trigger is `page-load`, `idle` or `visible` also starts loading on the first `focusin`, `keydown` or `pointerdown` inside it, and the press that started the load is replayed through the same capture-and-replay path once the target has mounted, so a keyboard reader who reaches a deferred island before its runtime arrives does not spend the key press on markup nothing is watching; the listeners come off when the load and mount finish, or when the five-second ceiling expires first, and the queued press is then replayed into the target as it stands rather than the listeners staying armed and swallowing every later key press.

Example:

```vue
<ClientEnhance
  name="chart"
  trigger="visible"
  :options="{ datasetId: 'sales' }"
/>
```

## Vue islands

Vue remains an explicit compatibility/runtime boundary, not the normal Resux component model.

Existing islands preserve compatibility by defaulting to immediate mounting:

```vue
<VueIsland name="RichEditor" :props="{ documentId }" />
```

Non-critical islands can opt into the same demand-driven trigger model:

```vue
<VueIsland
  name="AnalyticsChart"
  trigger="visible"
  :props="{ range: '30d' }"
/>
```

An `interaction` island must render useful fallback children on the server. The fallback gives pointer, focus, and keyboard interaction a reachable boundary before the Vue module exists:

```vue
<VueIsland name="AccountMenu" trigger="interaction">
  <button type="button">Open account menu</button>
</VueIsland>
```

A `manual` enhancement or island stays dormant until application browser code explicitly activates its element or selector through `window.__RESUX_ACTIVATE_DEFERRED__(targetOrSelector)`. That activation loads the runtime if necessary and then activates the selected deferred target.

Once the full runtime is present, Resux still honors scheduled triggers instead of mounting every deferred island indiscriminately. In-flight island imports are cancellation-aware, so route replacement cannot mount an island into a detached subtree.

### Server rendering an island

A bundled server build (`resux build`, `server: "bundle"`) renders each Vue island to HTML during the request, from the
same serialized props the browser mounts it with, and the browser hydrates that markup instead of building it again.
The island's markup is in the first response: it paints before any island JavaScript runs, and its text is in the
document for a crawler that runs no JavaScript.

The container of a server-rendered island carries `data-rx-vue-ssr`. That attribute is the only difference the client
entry looks for: with it the island is hydrated, without it the island is mounted into an empty container as before.
No page or component code changes, and an app with no islands builds byte for byte as it did.

Children stay fallback-only. The children of a server-rendered `<VueIsland>` are kept beside the container, wrapped in
an inert `<template data-rx-vue-fallback>`, and are removed once the island has hydrated. They are in the HTML and
never reach the island's slot, so `<slot>` inside the island still renders empty, exactly as it does without server
rendering:

```vue
<VueIsland name="RichEditor" :props="{ documentId }">
  <p>Loading the editor…</p>
</VueIsland>
```

An island is served exactly as it was before server rendering, with its children inside the container, when:

- it is marked `client-only`;
- its trigger is `interaction`, because its children are the click target before the island exists;
- the build has no server renderer for it (a dev build, or `server: "modules"`);
- rendering it throws. The page still renders, and the build log carries a warning naming the island.

```vue
<VueIsland name="MapCanvas" client-only :props="{ center }" />
```

`client-only="false"` is not client-only. Use the flag for an island that cannot render on the server: one that reads a
browser global, or one whose setup needs the DOM.

The build warns when an island reads a browser global while it sets up, at the top level of its script or in a
`computed` getter. That read is `undefined` on the server, so the island's first render can differ from the browser's,
and Vue does not repair a class or attribute mismatch in production. Read the global in `onMounted` instead, or mark the
island `client-only`.

An island's props expression is evaluated once per render. The value it returns is serialized into
`data-rx-vue-props`, and the server renderer is handed `JSON.parse` of that same serialization, so the attribute and the
server render cannot disagree even when the expression is not constant. A `Date` arrives as the same ISO string on both
sides, `Infinity` and `NaN` arrive as `null`, and a key whose value is `undefined` is absent. Evaluating the expression
twice, or rendering from the live object, would serve one value and hydrate another.

If the server build cannot compile the islands, the build still succeeds: it warns, naming every island, then serves
every island client-only, which is what happened before server rendering existed. The warning is the only signal that
server rendering went away, so a build log that is not read is a page that silently lost its first paint. The fallback
is narrow on purpose: it covers a failure the bundler reports at an island's own file or at the entry generated for it,
while an unsupported server asset query or any other failure still fails the build.

The browser-global warning is a heuristic. It reads both script blocks, and it ignores a name the script declares
anywhere, so a local or a prop called `location` is not mistaken for the browser's. It does not see a read inside an
arrow function called during setup or from the template, a read through `globalThis`, or a getter passed to `computed`
without being written inline; and one local declaration of a name silences that name for the whole script.

Server rendering adds the island's own render work to the request. `vue/server-renderer` is already a dependency of
`vue`, so it adds nothing to install.

## Server-first and streaming rules

The server should do work that does not require browser capabilities. Client boundaries should stay as deep and narrow as practical.

Resux should continue to:

- render useful HTML on the server;
- serialize only state that is needed to resume;
- avoid duplicate server/client data fetching where serialized results are sufficient;
- stream shell/body/tail output when response semantics allow it;
- keep client-only packages and Vue-owned UI behind explicit boundaries.

Streaming and resumability solve different problems: streaming improves when HTML arrives; resumability reduces how much work must be replayed after it arrives.

## Compiler-first rules

The compiler should remove work from runtime whenever it can do so safely.

Preferred direction:

- extract event metadata at compile time;
- generate direct expression/handler closures rather than runtime interpretation where possible;
- split handler/client modules at the narrowest useful boundary;
- statically identify server-only and client-only work;
- produce deterministic manifests that let runtime loading stay demand-driven.

Do not move complexity into the browser when build-time analysis can make the decision once.

## Navigation and prefetch

Resux may use intent-based route prefetching after the client runtime is active, but route prefetching must not itself force a static initial page to boot the framework.

Rules:

- native navigation is the pre-resume fallback for a link nothing is waiting on, and the release for a held click when the runtime is marked failed or does not arrive;
- prefetch on clear intent rather than fetching every possible route;
- a pointer over a link and keyboard focus on it are both intent: prefetch fires on `pointerover` and on `focusin`, so a keyboard user prefetches on Tab;
- a speculative request that fails cools down before it is tried again, while a real navigation to the same route still recovers at once;
- deduplicate route payload requests;
- keep failure cooldowns/timeouts;
- do not prefetch API/media/internal framework paths as page routes.

## Error pages

A request that matches no page, or a page that throws, is answered with an HTML page, unless the client asked for JSON: an `Accept` that names `application/json` before `text/html`, or a path under `/api`, gets a JSON body with the status, the reason phrase and the message when there is one.

- A project with its own `error.vue` renders that component for every other client, whatever `Accept` says: a request that sends no `Accept` header at all, or a bare `*/*`, gets the rendered page too.
- With no `error.vue` of its own, the framework's page answers a client that asked for HTML: status code, reason phrase and a link back to `/`. It ships no `<script>` at all, because that page has no client work, so it never pays for the runtime. A client that did not ask for HTML - no `Accept` header at all, or a bare `*/*` - gets one line of plain text instead: `Not found` for a 404, `Internal Server Error` for a 500.
- A 4xx message is shown, because the project wrote it for the reader. A 5xx message is never shown and never reaches the client: the page renders the reason phrase instead, and the payload carries no message either, so an internal error's text cannot leak through the HTML.
- A client navigation that fails falls back to a full load of the same URL, which renders the error page, and dispatches `resux:navigation-error` once. A second attempt does not re-enter the fallback.
- `useError()` reads the error from a component or a plugin, on the server and in the browser, and is null on a normal page render. The error object also travels in the payload, so the browser reads the same status the server rendered.

## Performance guardrails

`npm run report:runtime` and `npm run check:runtime-size` track both the complete generated browser runtime and the Resume-First bootstrap.

The bootstrap has its own strict size budget because it is the code allowed onto the critical path for deferred pages. The current guardrails are 16,700 B raw and 5,280 B gzip for the bounded worst-case bootstrap (32 event names of 64 characters, with deferred enhancements and Vue islands). The trigger scheduling code (visible, idle, interaction, manual) is only included on pages that have deferred targets. A plain resumable page with one click handler ships 6,926 B raw and 2,310 B gzip of inline script in the served HTML, beside a 2,147 B JSON payload; `npm run test:perf` measures both on every run of the browser job and records them in `scripts/lib/resume-page-figures.json`, which `npm run check:docs-numbers` asserts this sentence against. The event names are data, not script: a page carrying 32 distinct event types serves 8,389 B raw and 2,886 B gzip of inline script and event data in total, and 32 names of 40 characters each add 1,584 B (measured at main `cb8472d`). The budget above is the synthetic bound at 32 names of 64 characters; a page past the bound is served eager instead, so no page carries more than the bound. Growing the full optional runtime and growing the initial bootstrap are not equivalent regressions.

The budget is measured against the bounded worst-case serialized event set, not a small hand-picked sample. Resume-First allows at most 32 distinct event names of up to 64 characters in the inline bootstrap; documents beyond that bound fall back to eager runtime loading instead of silently exceeding the bootstrap budget. The gzip guardrail uses deterministic low-redundancy valid names at the full bounds so shared prefixes or repeated filler cannot make the worst-case fixture artificially easy to compress.

A performance change should answer:

1. Does a static page still ship zero Resux JavaScript?
2. Does an event-only/deferred page still avoid the full runtime before its trigger?
3. Did the Resume-First bootstrap remain within budget?
4. Did the change accidentally widen a server/client boundary?
5. Does the existing runtime still preserve event semantics after resumption?

## What Resux takes from other frameworks

These are architectural lessons, not copied public APIs.

### Qwik — resumability

Qwik documents resumability as pausing server execution and continuing in the browser without replaying the full application through hydration. Resux follows the same high-level objective for normal components: serialize the information required to continue and lazy-load code on demand.

Reference: https://qwik.dev/docs/concepts/resumable/

### Astro — static HTML and explicit islands

Astro's islands model keeps most of a page as static HTML and hydrates only explicitly interactive islands. Resux applies the same cost discipline: zero-JS server HTML is valid output, and Vue is an explicit island boundary rather than a page-wide default.

Reference: https://docs.astro.build/en/concepts/islands/

### Angular — deferrable work and event-aware activation

Angular's `@defer` and incremental hydration model demonstrate the value of viewport/interaction/idle-style triggers and preserving user interactions while deferred code becomes ready. Resux uses trigger-driven client work and preserves the original resumable event across runtime loading.

References:

- https://angular.dev/guide/templates/defer
- https://angular.dev/guide/incremental-hydration

### Nuxt — ergonomic lazy hydration and server payload reuse

Nuxt exposes visibility, idle, interaction and other lazy-hydration strategies, and its SSR data utilities avoid repeating server fetches on the client. Resux keeps similarly ergonomic trigger choices while applying them to resumable work rather than making hydration the default component lifecycle.

References:

- https://nuxt.com/docs/4.x/directory-structure/components
- https://nuxt.com/docs/4.x/api/composables/use-hydration

### Next.js — narrow client boundaries, streaming and intent prefetch

Next.js recommends keeping interactive client boundaries focused while rendering server-capable UI on the server. Its App Router also combines streaming and route prefetching. Resux follows those principles without adopting React Server Components as its component protocol.

References:

- https://nextjs.org/docs/app/getting-started/server-and-client-components
- https://nextjs.org/learn/dashboard-app/streaming
- https://nextjs.org/docs/app/guides/prefetching

### Svelte — compiler-driven lean output

Svelte explicitly uses a compiler to turn declarative components into lean optimized JavaScript. Resux should likewise prefer compile-time extraction and specialization over expanding a generic browser runtime.

Reference: https://svelte.dev/docs/svelte/overview

## What Resux should not copy

Do not add a feature because another framework has it. A feature belongs in Resux only when it supports the framework's architecture and can be tested as a real contract.

In particular:

- do not make hydration the default for normal Resux components;
- do not add a second component/runtime model that competes with resumability;
- do not load client code merely to emulate SPA behavior;
- do not hide large startup costs behind convenience APIs;
- do not claim benchmark superiority without reproducible measurements.

The target is concrete: **useful HTML first, zero work when no client work exists, and resume only the smallest required behavior when demand appears.**
