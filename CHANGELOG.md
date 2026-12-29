# Changelog

All notable changes to Resux are documented here.

Resux follows Semantic Versioning. Before 1.0.0, minor releases could contain breaking API changes that were documented here.

## [Unreleased]

### Fixed

- images: a media fetch that carried the visitor's credentials no longer leaves an answer another visitor can be served. The generated-media cache was keyed by the transform alone - source, format and options - and the URL carries no per-visitor part, so on a deployment whose authentication lives in the app, the first signed-in visitor's protected image became an entry any later request was answered from with no cookie at all, and the answer was stamped `public, max-age=31536000, immutable`, which a shared cache in front would keep for everyone. A fetch that carries a credential - the visitor's cookie, or the deployment's automation bypass secret - is now answered `cache-control: no-store` and written to no cache entry, on the stateless transform endpoint and the generated-media path alike, and the stateless deployment wrapper no longer stamps a public CDN directive over a `no-store` the handler set. A fetch that carried no credential caches exactly as before, which is what stops the fix from being "turn the cache off": an anonymous request for a public source still writes its entry and is still answered `x-resux-cache: hit`. The cost is stated in `docs/media-on-protected-deployments.md`: an app that sets any cookie on its image requests keeps no shared entry for its own images.

- halal: a keyword pattern no longer matches inside a longer run of letters or digits, so a term that appears only as part of a generated or minified name is no longer content. A build of a real app was blocked on `cSam` inside `_kExcSam9fQ`, a minified identifier in a third-party bundle the app ships, and a block cannot be waived by any flag, config or approval - so the only route the tool left was renaming the minifier's identifiers, getting past the guard, and again for every bundle the project ever ships. That build now passes, and it is the direction most projects will see. The other direction is real and stated here: a project that was relying on such a match being flagged will see it no longer flagged, and the built-output pass no longer asks for a signed approval on a term hidden inside an identifier, because with the rule stopping at names there is nothing left for that approval to cover. What still blocks is what a reader can see: prose, string literals, slugs, routes and env var names (`CASINO_API_KEY`), because any non-letter ends a word; a plural `s`, so `casinos` and `keyloggers` are still the same word; and the three- and four-letter stems keep the camelCase and glued-compound forms they had, so `RibaFinance`, `riba_loans` and `onlinebetting` still match. There is one rule set, so the source scan, the built-output pass, the runtime response scan and `readHalalBody` all move together. `docs/halal-runtime.md` describes what the pass covers.

## [1.20.0] - 2026-12-28

### Upgrade note

- halal: a package declared only as an `optionalDependency` or a `peerDependency` is now judged like any other, so a build that passed before can fail after upgrading. Both fields were outside the gate: the dependency rules read `dependencies` and `devDependencies` and nothing else, so a package declared only there was neither checked by name nor by its manifest, and `dependencyMetadata` counted neither. That was a hole rather than a technicality - an optional dependency installs on the platforms it supports and can ship from one of them, and a peer dependency is a package the consumer installs - so a project carrying a blocked package in either field shipped it through a gate that reported clean. All four manifest fields now reach the rules and the count, and the signed report records where each declared package came from: `declaredDependencies: Array<{ name, field, installed }>`. The human-readable report lists the declared packages this tree does not install, so one that matches a rule but cannot ship from here - `fsevents` on Linux is the case that made this visible - is a finding a person can confirm rather than one nobody sees. A project whose optional or peer dependencies include a package a rule refuses will now stop at the build, and the report names the package and the field it came from. The levers are the ones the gate already had: remove the package, or replace it with one that passes; or set `halalAI.categories[<category>]` to `allow`, `warn` or `review` for the category it trips. That setting is project-wide and broader than one package, so it is a decision about the app rather than about this dependency - and for a `peerDependency` the only route is your own library: if it declares the peer, it has to drop or replace it. `docs/halal-runtime.md` describes what the pass covers.

- resume: every page now carries a `data-rx-resume` attribute, and a page whose runtime has not registered ten seconds after it loaded flips it to `failed` and prints one console warning: "[resux] the client runtime did not start: its script failed to load or it never registered." Two things to expect after upgrading: a markup assertion will see the attribute, and a deployment where the runtime script never arrives - a CSP that blocks it, a 404, a rewritten URL - now says so in the console instead of rendering a page that looks healthy and does not respond. Pages whose runtime starts behave exactly as before.

### Changed

- deploy: a Vercel deployment now serves the build's own `.br` copies instead of the edge re-compressing the original at its own quality. The edge never negotiated the files the build already writes, so every app on that target paid for compression it already had: on a live deployment the runtime chunk is 186,792 B, the build's `.br` is 50,584 B, and the edge served 60,619 B with brotli and 59,253 B with gzip - about 10 kB on that one chunk and roughly 15% on script and stylesheet bytes. The routed copy answers `content-encoding: br` with `vary: accept-encoding`, and decoding it gives the original back byte for byte. (#1147)
- cli: `resux --help` describes `--json` as `Print JSON output for inspect or check`, because `resux check --json` prints the check report as JSON too and the line named only `inspect`. Text following behaviour; no logic changed. (#1133)
- create: `--features` no longer lists `seo`, which the default, full and dashboard templates already ship. The line read as "SEO is something you opt into", and a developer leaving `seo` out concluded the SEO markup was left out - false for every template most people start from. Two lines under the flag now say which templates carry it and what `seo` is for. (#1140)
- npm: both packages carry descriptions and keywords that say what they are, in place of internal shorthand - `resuxjs` from 7 keywords to 16, `create-resuxjs` from 3 to 12, verified by reading `package.json` out of the packed tarballs rather than out of the file. (#1137)
- halal: a package declared only as an `optionalDependency` or a `peerDependency` is judged like any other, and the signed report records the field each declared package came from - see the upgrade note above, which says what a build that passed before can now fail on. (#1134)

- fonts: a font family that sets both `strategy` and `deferUntilPageLoad` now says which one won instead of loading lazy in silence. The build prints one warning naming the family, both keys with their values, the key that won - `deferUntilPageLoad` when it is true, `strategy` when it is false - and the strategy the family resolves to; a family's own `strategy` beating the module-level `fonts.deferUntilPageLoad` says the same thing one level up. Nothing about the output changes, so a site that was loading lazy still loads lazy: what ends is the silence that made a changed `strategy` look like it had no effect. (#1161, #1162)
- snapshot: a page whose snapshot entry replaces an app-level entry for the same target now prints a warning at build time naming the app key and path and the page file that won. The page still wins, because overriding what a layout shows is the point of declaring it there; the line is what turns a badge that quietly stopped updating into a file to open. (#1162)
- build: the runtime-size figures in the README are now measured on the chunk an installed copy builds, not on this repository's linked checkout. `scripts/report-runtime-metrics.mjs` packs the tarball, installs it into a scratch app and builds that, so the numbers describe what `npm install resuxjs` gives you rather than what a developer's own tree produces - the two resolved different Vue versions, 3.5.47 in the linked tree against 3.5.48 in an install, and the same chunk measured 2,091 B apart. The record carries the Vue version its figures were taken with, and `check:docs-numbers` now fails when the installed Vue is not the one recorded, so a figure can no longer be attributed to a dependency resolution it was not measured under. (#1163)
- resume: every page now says whether its client runtime started. The page root carries `data-rx-resume`, `pending` when the page is served, `resumed` once the runtime registers, and `failed` if it has not registered ten seconds after the page loaded - and in that case the page prints one console warning naming the two causes: "[resux] the client runtime did not start: its script failed to load or it never registered." Nothing a working page does changes; what changes is that a page whose runtime never arrives reports it instead of looking fine. (#1150)

### Fixed

- i18n: a locale prefix written in capitals now resolves the same on the server as it already did in the browser. The client lowercased the path segment before matching it to a configured code and the server compared the raw segment, so `/EN/about` was `/en/about` in the browser and `/en/EN/about` on the server - the prefix stacked into a path the site does not serve, and hydration rewrote a working link. (#1155)
- images: an image provider name is now matched regardless of case, so `providers: { cdn }` with `provider: "CDN"` takes the configured provider on the server as it already did in the browser. Before, the page was served a `/__resux/image` URL and rewritten to the provider's URL once the runtime registered. (#1156)
- i18n: the client's `localePath` and the server's `buildLocalePath` now build the same URL for the same call. They are two copies of one rule and had drifted twice: an unconfigured locale code resolved to the default locale on the server and came back raw from the client, so under `prefix` the SSR HTML carried a working link and hydration replaced it with a 404; and the client parsed its input as a URL, where a leading `//` is a protocol-relative authority, so `"//about"` arrived as host `about` with pathname `/`. The client splits the path as text now, as the server does, and the locale code is trimmed before it is lowercased. Proven by lifting the shipped function out of both builds and comparing them over 357 input and strategy combinations. (#1127)
- server: `resux start` and `resux preview` serve the `sitemap.xml`, `robots.txt` and `llms.txt` the build generated. `resux build` writes them into `.output/public`, the tree a deployment serves, and the local server looked only in the app's `public/` directory, so checking SEO or AEO output before deploying returned a 404 for a file the deploy answers 200. `.output/public` now joins the places the server looks for a static file - searched after `public/`, so a project that writes its own copy keeps it, and only for files that exist there. `llms-full.txt` is served the same way wherever the build writes it, which is every target that prerenders pages; on a server target it is produced per request by the deployment, so a preview of that target does not answer it yet. (#1164)

### Docs

- README: the "See it running" line links the live NŪN storefront build and shows it, so the published README carries a working example rather than a description of one. (#1136)
- README: the byte sentence states two rows, each labelled with the build it belongs to - what this tree builds and what installing the published package costs - instead of attributing this tree's figures to the published version, and says the release that makes this tree's build the published one turns them into one. `check:docs-numbers` now checks the package row against `scripts/lib/published-figures.json` and fails when the version the sentence names is not `package.json`'s. (#1153)

## [1.19.1] - 2026-12-26

### Changed

- docs: the README sends every documentation link to the canonical host, https://resux-docs.vercel.app, in place of the GitHub Pages site, which keeps working, and states the byte figures this build produces - 186,792 B and 40,943 B raw, 58,622 B and 9,404 B gzipped, about 182 KiB on disk for the runtime chunk, 228 KB raw together - in place of the ones the build before it left behind. Page paths are unchanged, so a bookmark or a link from an article still lands on the page it named, and the README the npm package ships carries both.
- manifest: the build manifest now records the image transforms the build can read. `imageTransforms` was written as an empty array, so `resux inspect images` printed `"transforms": []` for every app; it now carries each image tag's literal transform with the file and line it was written on, and beside it the count of transforms the build could not read - image tags whose transform prop is a binding, and `useResuxImage` call sites whose options are computed at run time - so an empty list says "no literal transform in a template" rather than "no transforms". What a deploy carries is unchanged: it still decides on the coarse image-use record.

### Fixed

- fonts: a page reached by a client navigation keeps the font it was designed with. A self-hosted family in the lazy strategy ships as a stylesheet marked `media="print"` and switched on by a one-shot loader script on window load; a navigation re-applied that link in its declared state and the loader never ran a second time, so every page after the first rendered in the fallback face - measured on a live site, 44 font faces before the first navigation and 0 after it. The head sync switches deferred font links on itself now, which is what the loader would have done had it run. The first page is unchanged: the loader still owns its timing there, so nothing about the first paint moves.
- halal: the signed report says how much of a project's dependency metadata the scan could read. `dependencyMetadata: { declared, read }` records how many dependencies the project declares and how many of their manifests were read; when the two differ, the rest were judged by package name alone, so a description or a keyword the rules refuse was never seen. The build log warned about that gap and the artifact a person checks said nothing, which left a report that looked clean where the gate was weaker than it reads. The human-readable report says it in words when the counts differ, and `docs/halal-runtime.md` documents the field.

## [1.19.0] - 2026-12-26

### Upgrade note

- islands: `islands.server: "client-only"` no longer means what it meant in 1.18.3. It used to decide only what happened when the island server build failed; it now decides how every build renders islands. An app that set it to get past a failed island build gets no server-rendered islands at all after upgrading - re-read the setting before you upgrade.
- halal: `readHalalBody(event)` is now `readHalalBody(event, { appRoot })`, usually `process.cwd()`. A call without the option is refused with a message naming what to pass rather than scanned against the wrong root. Every handler that reads a request body through it needs the second argument.

### Changed

- islands: `islands.server: "client-only"` now decides how a build renders islands, not only what happens when the island server build fails. 1.18.3 shipped it as a failure-path switch: a build whose islands compiled still wrote a renderer and rendered them on the server, so an app that had written `"client-only"` got server-rendered islands and a setting that did nothing its name says. The build reads it where the renderer decision is made now: with the setting, no island server module is written, no island renderer is compiled, the manifest carries `export const islandsServer = "client-only"` and no `vueIslandRenderers`, and the build warns once, naming every island and saying each is served as an empty container and mounted in the browser. The fallback goes with it: a build that asks for server-rendered islands and cannot compile one still stops and names the islands, and no build tries to render islands and then degrades after the fact. A deploy of a client-only build warns once instead of refusing the artifact, as before. Proven in `tests/islands-server-client-only.test.ts`: a client-only build writes no `.resux/server/vue-islands`, and neither its manifest nor its server bundle carries a renderer while both carry the record; the same fixture without the setting still writes the renderer, which is the control that keeps the test from passing on a build that stopped rendering islands for everybody.
- fonts: a font the scan found and could not self-host no longer stops the build. The scan reads a family out of CSS the project wrote for other reasons, so a provider outage is not a defect in the project and a build that stops on one cannot be fixed by the person running it - which is what a 503 from a font CDN did to CI. `scan.onError` now defaults to `"warn"`: the family keeps the runtime stylesheet link it had before the scan existed, the build names the family, the file and line it is used at, and the warning says the build carried on and the page will request that family from the provider at runtime. `scan.onError: "error"` restores the stop for a project that would rather not build than serve a page whose font is not the one it names. The licence half follows the same rule: a family whose files arrived and whose licence text did not is left out of the output rather than shipped without the terms it is redistributed under (`scan.onLicenceMissing` now defaults to `"skip"`; `"error"` and `"warn"` are unchanged), so a licence fetch that fails cannot ship an unlicensed font or stop the build.
- fonts: a font the project declares in its own config is refused when it cannot be delivered at all. A Google-hosted family the build self-hosted no files for is delivered by the runtime stylesheet link, so the build now probes the exact link the page will request: a family Google answers for and does not serve - a typo, or a family the provider retired - stops the build, naming the family, saying the page would have rendered in a system fallback, and giving the three ways out. A probe that cannot reach Google is not evidence about the family and does not stop anything: the link is kept and the warning says the check could not run. A family Google does serve keeps the documented runtime link and its warning. The distinction is the point: a declared family is a demand, and the build refuses one it cannot keep; a discovered family is best effort, and the build says what it did instead of stopping.
- halal: `readHalalBody` takes the app root, and requires it: `readHalalBody(event, { appRoot })`, usually `process.cwd()`. This is an API change - every handler that calls it needs the option. The reason is the blanking below: the root that matters is the directory the server runs from, and a root resolved from the framework's own module is a different directory in a bundled deployment, which is the deployment the blanking exists for. A caller that does not pass it is refused with a message naming what to pass, rather than scanned against the wrong root.
- halal: a runtime response refusal now says where the hit is. The line named the matched pattern and nothing else, so a refusal on a runner read `matched: "csam"` with no offset and no shape, and answering it took a probe round. It now prints the offset and a masked window around each hit - the matched letters as asterisks, the characters either side shown - the same shape the built-output pass prints, and says when a hit exists only in a normalized variant instead of inventing an offset.

- config: a value with a fixed accepted set is read through one reader, and a value the build cannot act on stops it naming the field, the value and the set. The contract is the same for every field: absent - `undefined`, or `null`, which a JS config writes for "unset" - takes the default, and everything else must be one of the accepted values. An empty string is not "unset" and a number is not a near miss. This is a behaviour change for `builder` and `serverBuilder`, which used to fall back on an empty or non-string value: silently choosing a builder for a project is how a build ends up not being the build that was asked for. The reader is `assertOneOf`/`readOneOf` in `src/core/config.ts`.

- config: every framework-level value with a fixed accepted set is now checked in one pass, `validateResolvedConfig`, called from `resolveResuxConfig`: `i18n.strategy`, `i18n.locales[].dir` and each `packages.mode[...]` refuse a value the build cannot act on, naming the field, the value and the set. Each of these was read with a fallback somewhere downstream, and what that fallback did was measured on the tree before the change. `i18n.strategy: "no-prefix"` stayed `"no-prefix"` in the resolved config and reached the runtime as `prefix_except_default`, the default, so the project's choice of URL structure was silently replaced by the one it had not asked for. `i18n.locales[].dir: "rtl2"` became `"ltr"`: an Arabic locale declared with a typo rendered left to right, and `resolveLocaleDirection` returned `"ltr"` for it where `"rtl"` returns `"rtl"`. `packages.mode["x"]: "clientonly"` was read as `ssr`, the default, where `clientOnly` is what the project wrote. Each set comes from the declared type - `RESUX_I18N_STRATEGIES` and `RESUX_PACKAGE_MODES` are the arrays their types derive from - so a value and its check cannot drift apart. The compiler's own package-mode read goes through the same reader, so a config path that never reaches the resolver refuses too.

- config: `compatibilityDate` refuses a value that cannot be a Nitro date instead of silently using the framework default, which moved Nitro's behaviour without a word. `"2026-5-20"` resolved to `"2026-05-20"`, the framework default, indistinguishable from not writing the key at all. It accepts `YYYY-MM-DD` and a real calendar date, and nothing narrower: the framework default is not a range, and a date in the future is legitimate.

### Fixed

- halal: a project opened through a link no longer has its own path read as content. A build root reached through a link is one directory with two spellings, and the scans blanked only one of them, so the spelling the build was handed survived into its output and the child-safety rule read the directory's own random name as content: a clean build refused over its own folder name. macOS is where it surfaced, because its temporary directories are links, and a project opened through a link has the same shape on any platform. Both passes that blank a build root now blank the spelling the build was handed and the real path it resolves to, and the two passes that read a request or a response body blank the same list, so a body carrying either spelling is read the way the build read it.

- compiler, deploy: a build records image use for the components the framework actually ships, and for an endpoint URL written by hand. The record held three names - `useResuxImage`, `<ResuxImage>` and `resuxImage` - and `ResuxImage` is not a tag Resux renders, so the common case was invisible: a page whose only image use is `<ResuxImg src="/hero.png" width="64">` recorded no image use, the deploy carried none of the optimizer's packages and said nothing, and every image on that page answered 501 on a deploy that reported success. The record now counts every tag the compiler validates as an image (`ResuxImg`, `NuxtImg`, `NuxtImage`, `ResuxPicture`, `NuxtPicture`), read from that one list so the two cannot drift again, plus the literal `/__resux/image?` anywhere in a project source - a URL that asks the endpoint for something without naming a component. The query is part of that literal on purpose: the bare path is written into every app's generated `nitro.config.ts` as a route rule, so matching it recorded image use for an app with no image in it at all, which is the same defect in the expensive direction. The record still does not see a URL assembled at run time from pieces, and it leans towards carrying: a false positive costs 19 MB, a false negative costs broken images on a green deploy. The deploy warning says what actually breaks, because "the image endpoint will answer 501 on its first request" was not true - measured on a built artifact with no optimizer, a request that asks for no transform is served unchanged from the source, only a request that asks for a width, height, quality or format answers 501, and an app whose image URLs are built for another provider never reaches the endpoint. The 501 body no longer names `<ResuxImage>`, which renders nothing; it names `<ResuxImg>` and leads with the fix that applies when the app already renders images through it.

- halal: both runtime scans read a body without the build's own paths. The source and built-output passes blank the project root wherever it appears, because a root named at random is a machine value and a path is not content; the two passes that read a body at request time did not, so a page or a request that printed its own root could be refused by a rule the same text passed at build time. The response scan takes the app root from the scanner that already held it, the request-body scan requires the caller's (`readHalalBody(event, { appRoot })`) and refuses a call without it, and both blank the same spellings in the same place, before the rules and their variants read the body.

- halal: the build's own absolute paths are no longer read as project text. A clean build failed on the name of its own temporary directory - the fixture built in `/tmp/resux-browser-CsAmUf`, the absolute path is written into every server chunk, and the child-safety rule is a bare substring, so 20 files "matched" a name nobody wrote. The rule is unchanged: a word boundary would stop matching `csamporn` and would still match `CsAmUf`, because the character after it is a letter either way, so narrowing it would lose real matches without fixing the false one. What is excluded is the machine value, the same way the pass already blanks content-hash ETags, generated chunk names and minifier-invented identifiers: the project root, in POSIX and Windows spellings and in the escaped form a JavaScript string carries, is blanked in place and at the same length wherever it appears in scanned text, and only where the match ends at a path boundary so `/app` does not eat `/application`. The source scan and the built-output scan both read the blanked text. A project that names its own folder after a flagged word is still read wherever the project writes its name - package.json, a page, a route - and a term inside real content is matched exactly as before, including one glued to a longer word. `tests/halal-build-root-path.test.ts` pins the blanking, the boundary, the real-content match and the end-to-end scan.

- compiler: a template expression that reads a setup local the compiler cannot classify now unwraps the ref wherever the read appears, not only as a bare interpolation or a single member read. A local assigned from a call to your own composable is not classified (the compiler sees the initializer's name, not what the call returns), so its reads were emitted as written, and each shape failed differently on 1.18.3: `{{ title + "!" }}` printed `[object Object]!`, `:data-x="title + 1"` wrote `[object Object]1` into the attribute, `v-if="pick(title)"` and `v-for="item in pick(title)"` handed the function the ref object, and `{{ studio.label.length }}` and `{{ studio.label.toUpperCase() }}` read the property off the ref object, found `undefined`, and failed the whole page with a 500 instead of rendering an empty element. Every read of such a local now goes through `unref` - a value handed to a call, compared, tested in a condition, or used as the base of a member or element read - in an interpolation, a dynamic attribute, `v-if`/`v-else-if`, `v-for`, `v-show`, `v-text`, `v-html`, a `v-model` member target and a handler body. The root of a member chain unwraps once, so a called member keeps its receiver (`unref(helper).format()`), an explicit `.value` read is left exactly as written, a classified ref still reads through `.value`, and imports, props, literal-initialized locals and template locals keep their plain read. No runtime bytes are added: `unref` is exported by both runtimes and returns a non-ref unchanged, so a plain local reads what it always did. The emitted expression grows by seven bytes for each read that did not already go through `unref` - a bare name and a single member read were already wrapped on 1.18.3 and cost nothing, so a page made only of those does not grow - and compile time is unchanged within run-to-run noise, because the expression was already parsed for the member rule and the wider rule only emits more edits. Proven in `tests/composable-ref-expression-unwrap.test.ts`, which fails on 1.18.3 with every shape above; the two boundary pins that recorded the old limit are updated with it.

- compiler: a `reactive()` local is read as the plain value it is, without an `unref(...)` around every read. The expression rule below wraps every read of a local the compiler cannot classify, and `reactive()` was one of them: `reactive()` returns a proxy of the object it is handed, never a ref, so the wrapper was correct and cost seven bytes per read for nothing. `readonly()` is deliberately not classified the same way: it proxies whatever it is handed, and `readonly(someRef)` is a ref, so a plain read there would print the ref object. Pinned in `tests/reactive-local-template-read.test.ts`, including the two controls.

- halal: a `halalAI.categories` action the build cannot act on now stops it, naming the value and the four accepted ones. Each of these was run against the rule path on the tree before the change. An action of `"blokc"` was read as neither allow, block, review nor warn: the match was recorded, the category was recorded, the reason line printed `[BLOKC] File content matches gambling pattern: "casino"`, no violation flag was set, and the verdict came back `allowed` with `riskLevel: "low"` and `recommendedAction: "No action required."` - a compliance control that had stopped blocking while the report said it had found the term. `""` was worse: the same page returned `allowed` with the reason line reading `[] File content matches gambling pattern: "casino"`, an empty tag where a decision should have been. A number crashed the rule with `TypeError: ruleAction.toUpperCase is not a function`, which the build guard reports as "the Halal report could not be signed or written" and follows with a sentence about the signing secret, which is the wrong place to look. `halalAI.categories` must also be an object; anything else is refused with the shape it should have. The rules read the action through the same reader, so the value they act on is the value that was validated.

- fonts: a value the fonts module cannot act on now stops the build, naming the field, the value and the set. Each of these was read with `===` or a cast downstream of the module that acts on them, so a typo was a different value rather than an error, and what it did was measured on the tree before the change. `fonts.families[].provider: "googel"` fell through to the inference that ends at `"google"`: the build registered the Google preconnects and stylesheet link for a family that had named no such provider, with no warning. `fonts.strategy: "lazi"` and `fonts.families[].strategy` reached the grouping that keys families by strategy and crashed the build there with `TypeError: Cannot read properties of undefined (reading 'push')`, naming neither the field nor the value. `fonts.families[].display: "optinal"` was cast back to `"swap"`, so the stylesheet link asked for `display=swap` where the project wrote `optional`, and the generated `@font-face` said the same. `fonts.scan.onError: "eror"` read as the stop path, so a scan error that the default carries past stopped the build instead; `fonts.scan.onLicenceMissing: "skipp"` read as the default `"skip"` and silently left the family out. All six are read through `readOneOf`, with the sets derived from the declared types (`RESUX_FONT_STRATEGIES`, `RESUX_FONT_DISPLAYS`, `RESUX_FONT_PROVIDERS`), and the value the module acts on is the value that was validated. A family with a `src` and no `provider` still takes the inference, which is what it is asking for. `fonts.providers` keys are checked against the same list for the same reason: the module forwards each key to fontless, so `providers: { googel: false }` configured a provider named after the typo and left the real one on. Proven in `tests/config-fonts-and-project-type.test.ts`, ten rows, each claim measured by removing one thing: with `readOneOf` neutered six rows fail - strategy, families[].strategy, families[].provider, families[].display, scan.onError, scan.onLicenceMissing - while the provider-key row stays green under that mutation because it checks its key through `assertOneOf` directly, and the three projectType rows stay green because no reader change reaches them; with only the provider-key check removed, that row alone fails; with only the warning removed, the two near-miss rows fail and the silence row stays green.

- halal: a `projectType` that is one edit away from a type carrying the education exemption is reported, not refused. The exemption is applied by comparing five strings (`education`, `news`, `recovery`, `academic`, `cybersecurity_training`), so a value that meant one of them and lost a letter to a spelling - `educaton`, `cybersecurty_training` - silently removed the exemption, and the rules the exemption relaxes were then enforced against a project that had claimed it. The build now warns once, naming the value and the type it is nearest, and carries on with the exemption off. A type that is another word warns not at all: `ecommerce`, `portfolio`, `website` and `general` are a project describing itself, and one that picks them has not lost an exemption it asked for. The rule reads the same list (`HALAL_EXEMPT_PROJECT_TYPES`), so the warning and the exemption cannot drift apart. Proven in `tests/config-fonts-and-project-type.test.ts`: a value one edit from an exempt type warns once, naming the value, the type it is near and the five; a near miss against a multi-word member (`cybersecurty_training`) does the same; an exempt type, an absent one and two other words (`ecommerce`, `website`) warn not at all; and with the warning removed exactly the two near-miss rows fail while the silence row stays green - the row that caught `isOneEditApart(x, x)` reading a valid type as a near miss of itself, which is why the condition excludes the set before it compares.

- deploy: a `deploy.target` the deploy cannot act on stops it, naming the field, the value and the six targets. Both readers dropped an unknown value and returned "the project named no target": `parseDeployConfig` spread the field only when `normalizeDeployTarget` returned something, and the source reader's alternation was the same closed list, so `deploy.target: "vercel2"` matched nothing. The build then deployed wherever auto-detection decided, from the environment, with the project's own setting silently doing nothing - the largest consequence in this class, because the build goes somewhere the person did not choose, and it also stopped counting as a deployment, so the signing-secret guard stayed off. The source reader now takes any quoted value and the target check decides; case and surrounding space are still accepted, and an empty string is refused rather than read as unset. Proven in `tests/deploy-target-unknown.test.ts`: an accepted target is read, `"vercel2"` and `""` stop with the field, the value and the set, an absent target stays unset, and with the check removed the two unknown rows fail while the accepted and absent rows stay green.

## [1.18.3] - 2026-12-25

### Upgrade note

- deploy: an artifact built before this release that has Vue islands and no island renderer used to deploy with a warning. It is now refused at the deploy step, and so is an artifact from a build the compiler ran with `BuildOptions.server` set to `"modules"`, a compiler mode rather than a `resux.config` key, which never writes a renderer. Both were shipping pages whose islands were empty containers while every route answered 200, which is why refusing them is the point. The consequence is that a pipeline which upgrades the CLI while deploying an artifact from an older build will stop at the deploy step. Rebuild the artifact with the CLI you deploy with, or, if the app can accept its islands being served from the browser when they cannot be compiled for the server, set `islands: { server: "client-only" }` and rebuild.

### Fixed

- compiler, deploy: a production build now stops when an island cannot be compiled for the server, names the island, and offers the opt-out. It used to warn and serve every island client-only, so the page rendered with its island silently gone and the build reported success: a substitution nobody asked for, shipped on a green run. The build throws with the island named and the reason attached, and the one way to accept a build whose islands cannot be compiled for the server is a setting the app writes down, `islands: { server: "client-only" }`. That setting decides what happens when the island server build fails, not how a build that succeeds renders: a build whose islands compile renders them on the server whatever it says. Only that setting runs the lossy build: the same warning as before, no island renderer, and `export const islandsServer = "client-only"` recorded in `.resux/server/manifest.mjs`. The deploy step reads that record: it refuses an artifact that has islands and no renderer, and one that has renderers and no bundle to carry them, naming what is missing and saying not to deploy it, while an artifact that recorded the opt-out deploys with one warning that says what it ships. At request time an island the manifest lists with no renderer in the loaded bundle warns once per island per process, naming what the manifest expected and what the bundle provided, instead of serving an empty container with no log line. Next.js, Nuxt and Astro all fail the build by default and make degrading an explicit, named choice (`typescript.ignoreBuildErrors`, a `.client` component, `client:only`), and this follows them. The record cannot outlive the build that wrote it: every non-incremental build cleans the output directory and rewrites the manifest before the island server build, so a project that drops the opt-out and then breaks its island stops and the deploy refuses the artifact.
- release: the `next` dist-tag tracks every release. A stable release used to leave it where it was, so `npm i resuxjs@next` installed 1.18.0 while `latest` was 1.18.2, and the README carried a warning telling readers not to trust the tag. The publish workflow's dist-tag job now runs on the release event as well as on a dispatch, so every published version moves `next` to itself, and a guard step in front of the write refuses any move that would lower the tag for either package, so a re-run of an older release or a dispatch from an old tag is refused rather than silently moving it backwards. `latest` is still asserted unchanged after the move.


## [1.18.2] - 2026-12-24

### Fixed

- security: every fetch the framework makes on your behalf - a font at build time, an image or video through the media endpoint, an icon from your provider, the AI endpoint your halal policy points at - is checked the same way: the address is resolved and refused if it is private, the connection goes to the address that was checked rather than to whatever the name resolves to a second time, and every redirect is checked again before it is followed. A build-time font download used to check the scheme of the URL it was handed and then fetch with `redirect: "follow"`, so an https origin answering 302 to loopback or link-local made the build fetch a private address and ship that body as a font, and the same fetcher wrote the licence text beside it; `fonts.json` recorded the URL that was validated rather than the one that served the bytes, so the provenance a licence is traced through was the thing a redirect falsified. The font downloader, the variable-range lookup, the icon provider and the runtime classifier now share one guard with their own policy each. Two things a browser cannot do, and we do not pretend otherwise: it cannot see what a hostname resolves to, and it cannot inspect the hops of a redirect, because the browser makes that decision itself. So the icon fetcher, when it runs in the reader's browser, checks the URL it was given - the scheme, any credentials in it, a literal private address, a `.local` name - and cannot check what that name resolves to or where a redirect lands; that request is made from the reader's own browser to a URL your project named, and a browser will not let a page read a response from a private address the page was not served from. When the same fetch runs on your server, at build time or in server rendering, the address is resolved, refused if private, and pinned, and a redirect is read and re-checked rather than followed. A project that self-hosts its icon provider or runs a local model endpoint is unaffected: those are configured origins, and a hop on that exact origin is trusted on any redirect, so a local classifier that answers 307 for a missing trailing slash still answers, while a redirect to any other origin - another loopback port, or `localhost` where the endpoint said `127.0.0.1` - is refused on the server, because those are different origins. A loopback name that was never granted the carve-out is refused by name rather than resolved first, so a hosts entry cannot decide whether the refusal applies.
- compiler: a project that installs the framework as a symlink builds. The rule that stops a build inlining a module the content scan never read remembered the one module a package specifier resolved to, so a linked package's first relative hop was exempt and its second was judged as if the project had written it - `dist/fonts/index.js` imports `./scan.js`, and `scan.js` importing anything at all stopped the build with "resolves outside the project root, through a symlink", which is the shape `npm install` with a local path produces and the shape the deployment fixtures build. The unit it remembers is the package now: the nearest ancestor holding a `package.json`, at any depth, with the walk stopping at a `node_modules` boundary so a directory inside an install cannot borrow an ancestor's manifest, and a root that turns out to be the project or one of its ancestors refused outright. Nothing the project owns is exempt: a project symlink whose target leaves the tree is still refused with the same sentence, and so is a module in a folder the scan skips.
- icons: a self-hosted provider behind a proxy or a CDN keeps its icons in the browser, and a build-time icon fetch no longer follows a redirect into a private address. The transport picks its redirect mode by runtime: in a page, where the browser owns the redirect and a page cannot inspect the hops, it follows, which is what a provider behind a proxy needs; with no window - a build, server rendering, a script - it reads the redirect itself and validates the next hop before fetching it, so a provider answering 302 to a second loopback port is refused with no contact.
- fonts: a custom `fetchFont` written before this release keeps working. It may return the bytes alone, an `ArrayBuffer`, or `{ bytes, finalUrl }`; the outcome is normalised, and the requested URL stands in as provenance for a fetcher that cannot report where the bytes came from. `FontFetcher`'s type widened to match, which is why this is a patch release. Anything that is not bytes now fails with its own sentence rather than being read as an empty file.

## [1.18.1] - 2026-12-24

### Fixed

- media: the image endpoint's fallback now goes through the same fetch guard as the source. It used to be fetched raw after its URL was checked, so a redirect could move the request to another loopback port, a link-local address or a private one and that host's body came back as a 200 image. The guard pins the address it resolved, re-checks every redirect, drops the loopback allowance after the first hop, and applies the source size cap and the fetch timeout. The origin a fallback resolves against now comes from the app's own `siteUrl` rather than from the request's `x-forwarded-host`, and a loopback target is trusted only when the configured origin is itself loopback.
- media: an app that serves its own images from a loopback origin in production must now state `siteUrl`, or run as a dev server. The loopback allowance used to be open to any request; it is now granted only to an app that has said that origin is its own.
- media: with `siteUrl` set, a relative image source or fallback resolves against the configured origin rather than the origin the request named.
- media: an app that serves its own images on localhost without a proxy in front must set `siteUrl` to that origin; without it the media endpoint refuses a loopback source.
- deploy: an island renders on a deployed function again. 1.18.0 named `vue/dist/vue.runtime.esm-bundler.js` from the ui modules and `@vue/server-renderer/dist/server-renderer.esm-bundler.js` from the island renderer entry, and both are ESM statements in `.js` files inside packages that do not declare `"type": "module"`. A runtime that does not guess module type from syntax parses them as CommonJS and the named import fails at instantiation - `SyntaxError: The requested module 'vue/dist/vue.runtime.esm-bundler.js' does not provide an export named 'defineComponent'` - which is what a deployed Vercel function did: the island renderer threw, `renderVueIslandOnServer` caught it and served the island as an empty container, and every route answered 200 with nothing to read. It never reproduced locally, because Node's syntax detection is on by default, which is why the artifact gate passed on an artifact the platform could not run. `npm run build` now writes Vue's own file content into `dist/vue-runtime.js` and `dist/vue-server-renderer.js`, which are ESM by this package's `"type": "module"`, so the named exports come from the file the runtime parses, and the runtime-only property is kept: the full build with the template compiler is still never loaded. The build fails when either Vue file does not resolve, or when the entry it replaces is missing. Measured on a packed tarball installed into a clean project under `--no-experimental-detect-module`: `resuxjs/ui` 54 exports, `resuxjs/vue-runtime` 172 and `resuxjs/vue-server-renderer` 26, the same export names the 1.18.0 entries carried, and an app served from that install answers 200 with `data-rx-vue-ssr` and the island's markup where 1.18.0 served an empty container at 200. Client bytes are unchanged: 323,214 B raw and 99,568 B gzip for `tests/apps/vercel-island-artifact`, against the 101,500 B cap in `deploy-artifact-budget.json`, identical to the tree before the change on the same machine, and a built app's `halal-report.json` is unchanged too.
- ci: the ui runtime specifier is guarded by the shape a deployed runtime refuses rather than by one path. `tests/ui-runtime-entry.test.ts` asserted the literal `vue/dist/vue.runtime.esm-bundler.js`, which pinned a spelling instead of the property; it now accepts the package's own `resuxjs/vue-runtime`, still rejects bare `vue`, the `../vue-runtime.js` barrel and namespace imports, and fails on any deep `.js` path inside `vue` or `@vue/*` whatever the file is called - the class both of 1.18.0's specifiers belonged to. `scripts/test-ui-runtime-esm.mjs`, run in CI beside `test:artifact:serves`, spawns Node with `--no-experimental-detect-module` and imports the ui barrel and the server renderer entry, so this failure is caught on a tree rather than on a deploy.
- compiler: a shorthand property in a handler argument is written out and read through the same rule as the explicit spelling, so `@click="pick({ title })"` and `@click="pick({ a: title })"` now hand the handler the same thing. A helper call cannot stand in place of a shorthand name - `{ unref(title) }` is not an object literal - so the previous change excluded the form, which left the class half swept: `pick({ title })` on a ref a composable returned still passed the ref object while `pick({ a: title })` passed the value, two spellings of one object handing over two different things. The rewrite emits `{ title: unref(title) }` for a local the compiler cannot classify and `{ title: title.value }` for one it can, so a classified ref's shorthand is fixed too. A destructuring pattern is not a value the handler reads but a set of bindings it writes, and the first guard only looked one level out, so a pattern nested in a property, an array or a rest element was rewritten into something that does not build - three of those shapes were broken on main, and one emitted a truncated identifier that the resumability analysis then reported as an unsupported capture. One walk now climbs from the shorthand through object literals, property values, array literals, rest elements, spread assignments, parentheses, assertions and computed keys to the outermost expression, and asks that expression whether it is an assignment target; it stops at anything that is not a pattern container, which is what keeps `pick({ a: { title } })` - an object being built - on the rewrite path. Both edits a handler can carry, a span that grows the text and a `.value` that is inserted, are now applied in one descending pass: the second pass used positions measured before the first grew the string, so a `.value` after a rewritten span landed inside it - a dangling `.value` with an extra argument in a pattern, and in a handler with several arguments a double read of the first (`unref(title).value`, which is undefined) with every later argument left unwrapped. A single argument, or a composable ref in second position, was unaffected, which is why this read as correct until a handler took two. A plain local's shorthand, a template local's, and every pattern shape keep the form they have. Proven at the shipped code: the built page's handler module carries `record({ title: unref(title) })`, each pattern shape asserts the emission and is parsed rather than only read, and with the pattern walk disabled nine of the twenty-six tests fail, the two new pattern shapes among them, while with the single-pass edit reverted four fail - the two ordering tests, the two-argument double read and the three-argument case - and the single-argument, ref-second and repeated-local controls stay green. The browser check clicks the same page and reads `value:seed` where it read `ref-object`.
- compiler: a handler argument that is a bare local the compiler cannot classify now goes through `unref`, so `@click="pick(title)"` on a ref a composable returned passes the value the ref holds instead of the ref object. The compiler classifies a setup local by its initializer name, so `const title = useTitle()` was not a known ref: a classified `@click="pick(count)"` already passed `count.value`, and an explicit `@click="pick(title.value)"` passed the value, while the composable form handed the handler the ref itself. The read covers a bare local in any value position of a handler expression - an argument, an operand, an arrow's body - and not a callee, an assignment target, a shorthand property or the object of a member read, which the member rule already owns. A plain local and a template local keep the argument they had, because `unref` returns a non-ref unchanged, and it is the function the member read and the bare interpolation already go through, so the framework runtime is unchanged and every page that ships no handler ships the same bytes. The page's own handler code grows by the seven bytes each wrapped read costs, which is the price of the value arriving at all. A text interpolation keeps the narrower rule it had; this changes handler bodies only. Proven in the browser: the fixture page records whether its handler received a ref object or the value, and with the fix reverted the click reports `ref-object` where it now reports `value:seed`.

## [1.18.0] - 2026-12-23

### Fixed

- compiler: an unresolved `<VueIsland>` name suggests the island the reader probably meant. The list of islands a project defines is capped at five names and a count, so with fifteen islands a typo could name a line that did not include the island it meant; the suggestion is computed over every name, so `name="Countr"` against fifteen islands now ends with `Did you mean Counter?` straight after the sentence that reports the problem, and the line stops naming the misspelled path it would have to move to while it is naming the right one. One name the typed name is a prefix of is the suggestion, otherwise the nearest within two edits - or one edit on a name of three characters or fewer, where two reaches unrelated islands - and nothing is suggested when two names share the prefix, when two are equally close, or when nothing is close, because a wrong suggestion costs the reader more than silence.
- compiler: the island folder is read whatever its case, so `islands/Vue` mounts, and two files that produce one island name are a build error instead of one of them silently never rendering. Discovery read the literal path `islands/vue`; on macOS and Windows `islands/Vue` IS that folder, so a project written that way mounted on the author's machine and served nothing on Linux, where CI runs. Any directory under `islands/` whose name case-folds to `vue` is read now, including a symlinked one, and the misplaced-file warning stays quiet for both spellings because both mount. A link that points at nothing reads as a project without islands, as it did before; a link that loops, or that points at something which is not a folder, stops the build naming the path, and so does a plain file named `islands/vue`, because an island folder that cannot be read would build an app with no islands and say nothing. Two files that land on one name stop the build with `Two island files produce the island name Counter: islands/Vue/Counter.vue and islands/vue/Counter.vue`, because the alternative is a tie-break where one island never renders and nothing says so.
- deploy: a deploy artifact carries `.resux/manifest.json` beside its server, so `resux preview` serves what was built instead of rebuilding it. The build manifest is written beside the server rather than inside it, and the payload step copied only `server`, so every artifact shipped without it: the runtime stopped needing the file when the health endpoint began reading the manifest the way the page handler does, but preview still reads it, finds nothing, and rebuilds - a slow start that looks like a broken artifact. The file is copied beside each function's `server` directory when the build wrote one, at 969 B to 7 KB depending on the project, against a client artifact measured in hundreds of kilobytes.
- runtime: a component that draws itself, or two components that draw each other by exact name, is an error instead of a dead process. A page rendering `<NodeA>` where NodeA draws NodeB and NodeB draws NodeA rendered until the heap ran out: the request never answered and the process was gone, so every other request went with it. Rendering now stops at a nesting ceiling of 5,000 and throws an error that names the chain - `Component render depth exceeded 5000: ... -> NodeA -> NodeB -> NodeA` - so the request answers 500 and the server keeps serving; the next request on the same process is unaffected. The number is a ceiling on nesting, not a stack measurement: legitimate recursion renders 3,000 nested components (3,000 `<div>`s, one inside the next), so 5,000 sits above it with margin, a cycle is infinite so any finite ceiling catches it, and the constant is a one-line change because the error names the chain. `drawsTag` closes the short-name case, where a short name that resolves back to the component drawing it is an error; this closes the exact-name case. `dist/runtime/index.js` moves from 299,611 B to 300,750 B.
- components: a short component name that matches more than one component, or that resolves back to the component drawing it, is an error instead of a silent guess. A page writing `<Header>` used to render whichever of `PageHeader.vue` and `SiteHeader.vue` the iteration order reached first, and a component whose own name ended in the tag it drew rendered itself until the process ran out of memory; both now answer 500 naming the candidates or the recursion. A name that matches exactly still wins, and a short name that matches exactly one component still resolves, so `<GarySetion>` still finds `components/public/GarySetion.vue`. The message also keeps the sentence about where page components come from and the Vue boundary a Vue component needs. Nothing that resolved correctly stops resolving: a name that matches exactly still wins, a short name that matches exactly one component still resolves, and only the silent guess is now an error. `dist/runtime/index.js` moves from 297,396 B to 299,611 B on this base, with no client bytes.
- dev: `resux dev` stops rebuilding when nothing changes. Every compile writes and deletes a temporary config at the app root, which moves the root directory's own mtime, and the poller compared that mtime against its last value, so each compile looked like an edit half a second later: thirteen compiles in six seconds, still climbing when the server was killed, with nobody touching anything. The walk no longer counts the root's own mtime and skips the temporary config, and a save now coalesces through one quiet window instead of rebuilding once per watcher event, so one save is one compile (four before) and a quiet server stays quiet. A file deleted at the app root or a top-level directory renamed away is still noticed, which the root's own mtime was covering for. The watcher reports the app root itself when an entry appears or disappears in it, and that event was the build's temp config arriving as a save - a path predicate cannot tell them apart, because the root is inside the boundary and its basename is not the temp config's. The root's entry names decide instead: unchanged names mean the event was the build's own temp config and it is dropped, and a name that appeared or disappeared rebuilds as before.
- deploy: an island that uses `resuxjs/ui` renders on the server. The framework's ui output imported bare `vue`, which in a Node deploy resolves through `vue/index.mjs` to the CommonJS build whose `vue.cjs.prod.js` requires `@vue/compiler-dom` at load; a deploy strips that as build-only, so the import threw and an island using RxButton, RxInput or any other ui component was served client-only - 200, no `data-rx-vue-ssr`, no island markup - while an island importing only `ref` rendered, which is why it looked component-specific. The ui sources now name `vue/dist/vue.runtime.esm-bundler.js`, and the compiler's two Vue aliases are array-form `/^vue$/` because a string key also matched `vue/...` and rewrote the deep path into an unloadable double path. The fix carries a fixture app, `tests/apps/vercel-island-artifact`, measured at 323,214 B raw and 99,567 B gzip of client output on the machine that set the number, which moves by a few hundred bytes with the gzip build, and `deploy-artifact-budget.json` caps that gzip at 101,500 B - about 2 KB above the measurement, so the namespace-import spelling that costs +19,813 B gzip is red rather than allowed.
- runtime: a page that writes a component the page renderer cannot render says what to do about it. "Unknown component <RxButton>" read like a typo in a tag name and sent the reader looking for a registration to add; the tag was an Rx* component from `resuxjs/ui`, which renders only inside a Vue runtime boundary. The message now names both readings: a page renders the components it finds in `components/` plus the framework's own tags, and a Vue component - an Rx* one, or one of your own - renders inside a `<VueIsland>` or another explicit Vue runtime boundary, because importing it in a page does not register it with the page renderer. Measured on a built app: the same tag renders inside a `<VueIsland>` and answers 500 outside one, importing it in the page's script changes nothing, a `components/` file that renders it fails the same way, and a `components/` file that is itself a `defineComponent` builds and renders its template. The behaviour is unchanged - still a 500 at request time, still the same page - and only the text moved. `<component :is>` keeps its own opening sentence and its "registered or auto-discovered" instruction, and carries the same boundary sentence after them, from one shared constant, so the two sites cannot drift.
- compiler: a top-level key that names a built-in module which cannot claim it is a build error. `security: { contentSecurityPolicy: "..." }` and `performance: { ... }` built, served 200 and applied nothing, because the module declares no `meta.configKey` and so nothing reads the key; the warning beside it then told the reader to ignore the warning if a module provides it. Measured on a page served from a built app: top-level `security` answered 200 with no `content-security-policy` header, while `modules: [["resux:security", { contentSecurityPolicy: "..." }]]` sent it, and adding `modules: ["resux:security"]` alongside the key changed neither - the key is still read by nothing. The error names the key and the tuple form, and runs after the module claim path, so a module that declares `meta.configKey: "security"` reads the key and builds. A key no built-in module names keeps its warning, and the gate deliberately does not share that warning's once-per-process dedupe: a build error has to fail every build, including a watch-mode rebuild.
- compiler: a page that names a middleware the project does not have is a build error. `definePageMeta({ middleware: "authh" })` used to build, serve 200 and run no guard: the name resolved to nothing and the route went ahead with the global middleware only. The error names the file, the missing middleware and the ones that exist, and the check runs after `middleware:extend`, so a middleware a module contributes at build time is a real name. A middleware file no page names still builds, and a name built at runtime is not affected because `definePageMeta` only accepts JSON-like literals.
- compiler: a page that names a layout the project does not have is a build error. `definePageMeta({ layout: "dashbord" })` used to build and render the page bare, which is also what `layout: false` produces, so the typo looked deliberate and nothing said otherwise. The error names the file, the layout and the ones that exist; `layout: false` still builds.
- runtime: the deferred resume bootstrap is 212 B smaller in both variants - 14,786 B to 14,574 B without `resumeAtLoad`, 14,810 B to 14,598 B with it - while the two plain variants are unchanged at 5,960 B and 5,984 B, and the reason is a comment that was wrong. The note beside the interaction ceiling said a press that outlives the five seconds is dropped; it is not. The ceiling ends the listening, and every queued interaction is replayed into the target as it stands, so a press whose recorded path no longer resolves lands on the container rather than on the control it was aimed at, and a load that finishes afterwards still mounts the island. The note was removed from the shipped text rather than corrected in place, because the bootstrap is inlined into every page and a strict CSP pins it by hash: a deployment that pins either deferred variant's hash by hand sees it move with this release, from its 1.17.0 value to the one this version emits, while `getResumeBootstrapCspHashes()` still returns four sources, so a policy that joins that array only has to be recomputed from the installed version. The explanation now sits above `getResumeBootstrapSource()`, where it costs no bytes, and `tests/resume-ceiling-replays-the-press.test.ts` pins the three behaviours it describes.

### Changed

- compiler: an unresolved `<VueIsland name="...">` warning now names the islands the project defines. An island mounts under the name its path produces, not its file name - `islands/vue/a/b/Deep.vue` is `ABDeep` - so a page writing `name="Deep"` answered 200 with no island and a warning that said only that no island had that name. The warning lists them in order (`Islands in this project: ABDeep, Counter.`), naming the first five and then `and N more` so a project with forty islands does not repeat a forty-name line for every unresolved name, or says the project defines none, and keeps the sentence about where islands live and how a nested file is named.
- compiler: a `.vue` file under `islands/` that is not under `islands/vue/` warns and names the path it would have to move to. Discovery reads `islands/vue` - that is where the docs and the `<VueIsland>` warning both point - so a file at the root of `islands/`, or in a sibling directory, built, was served, and never mounted, and nothing said so. The warning names the file and the target path, and prints on every build rather than once per process. Whether `islands/` itself should become a supported location is a documentation decision rather than something this walk starts doing quietly.
- compiler: a top-level key that a built-in module would read, written without that module in `modules`, warns and names the entry to add. `i18n: { defaultLocale: "en" }` is a known config key, so the unknown-key warning had nothing to say about it, and with no `modules: ["resux:i18n"]` nothing read it either - locales that never load, sitemap rules that never apply. The warning names the key and the entry, `modules: ["resux:i18n"]` or the tuple form with the options inside it, and prints on every build rather than once per process, because a warning that appears only on the first build of a watch session is the one the reader never sees. It is the mirror of the build error for a key that names a module which cannot claim it, and that stays an error: there nothing can ever read the key, while here the module can read it and is simply absent. The message can only say "not listed" about a module whose name is genuinely absent from `modules`: an entry at that name which does not claim the key - a local module written in its place - stays silent, because a warning naming the wrong cause sends the reader to a line they can see is already there.
- dev: `resux dev` says when a compile finishes. The terminal sat still for the length of a build, so a request waiting behind one looked like a server that had stopped answering - on the Windows CI job a test waited 180 seconds for a page and the child's output carried nothing that said whether a compile was running. The first compile, before anything listens, prints `[resux] compiling...` and then `[resux] compiled in 1.4s`; a rebuild prints the completion line only, so an editor that saves on change does not turn the terminal into a scroll, and a rebuild that never completes prints no completion line at all. A failure prints `[resux] compile failed after 2.5s: <first line of the error>`. `resux build`, `preview` and `start` print none of these.

## [1.17.0] - 2026-12-22

### Fixed

- runtime: an error raised on a page renders the app's own error page in place, on the URL the reader is already on. Before this, a `showError` left the page as it was, and an aborted client navigation returned silently with nothing said; the reader was left on stale markup or on nothing at all. The client asks the server runtime for the error page (`POST /__resux/error`), which renders the app's `error.vue` with the `statusCode`, `statusMessage` and `message` it was given, and the client swaps it in, applies the head, clears the departed page's scope records and initializes the swapped-in markup so the error page's own controls register. `showError` still throws, so a caller that awaits a promise gets the error. The endpoint is POST-only (405 otherwise), caps the request body at 8 KB (413), answers 404 when the app has no error page and 500 when the render itself fails, and sets `no-store` with no CORS headers.
- deploy: an island renders on the Vercel preset. The function imported the plain server manifest, whose island renderers are dynamic imports of modules the bundler never saw, so the island arrived unrendered at 200 - the page a crawler and a no-JS visitor see. The deploy now ships the compiled SSR bundle (`server-bundle`) into the function, which the runtime already prefers over the plain manifest on the node target, so both targets render from the same compiled renderer. Measured on an app whose page carries an eager island: before, `/probe-island` 200 with no `data-rx-vue-ssr` and no island markup; after, 200 with `data-rx-vue-ssr`, its props and the island's rendered output, `/`, `/about` and a missing route unchanged. The bundle adds 41,021 B to the function. The 1.16.3 known limit that said an island is client-only on this preset no longer holds.
- deploy: an island renders on the Netlify preset too. Its function carried the plain server manifest and no compiled SSR bundle, so the island's generated module (`.resux/server/vue-islands/CounterIsland.mjs`) still imported the app's `.vue` and the island was served unrendered at 200 - the same gap the Vercel preset had. The function roots now get `server-bundle`, which the runtime prefers. Measured on the function as produced: `/probe-island` answers 200 with 19,358 B carrying `data-rx-vue-ssr` and its props, where the base function answers 19,197 B with neither. The plain manifest's renderer in the same function throws `Cannot find module <fn>/islands/vue/CounterIsland.vue`, whose importer is that generated module.
- docs: `framework-map.md` lists only the hooks the code dispatches. The generator counted `hooks.hook("...")` registrations alongside `callHook("...")` calls, so the section's own first line - every hook name the code dispatches - was false for `dev:before`, which the halal lifecycle registers as a marker its own tamper check reads and nothing calls. Registrations are collected apart now and named on their own line, so a module author is not told a name is a hook when nothing will call it.

- deploy: the Vue template compiler chain no longer reaches a node artifact, and the reason it was there is a resolution rather than a build step. An island's generated server module imports `resuxjs/vue-server-renderer`, a package subpath, so Node resolves it through an exports map - and `@vue/server-renderer`'s map answers the `node` condition before `module` and `import`, which is the CommonJS entry whose line 12 requires `@vue/compiler-ssr` at load. `resuxjs/vue-server-renderer` now re-exports `@vue/server-renderer/dist/server-renderer.esm-bundler.js`, so the subpath never reaches that entry. The runtime side never had the problem because `resuxjs/vue-runtime` names a file, `vue/dist/vue.runtime.esm-bundler.js`, and a path into a package bypasses the exports map. `deploy.buildOnlyDependencies` stays as a second guard over the same names; it is not what keeps them out.
- server: `/__resux/health` answers from the manifest the handler loads. It read `.resux/manifest.json` off the disk, a build file the deploy does not always ship, so the endpoint whose job is to report whether a deploy is healthy answered 500 with `ENOENT` on a site whose pages were serving fine. Measured on a packed artifact with that file deleted: 500 before, and after it 200 with the route and feature counts, `{"routes":1,"serverMiddleware":0,"serverHandlers":0,"routeRules":0}` and `{"vite":"build","server":"bundle"}`.
- runtime: a deferred island keeps no timer once its load wins. The ceiling is a `Promise.race` between the load and a five-second timer, and when the load won the timer stayed armed with its closure until it fired, once per activation. The id is now cleared on both paths - the `then`, where the load won, and the `catch`, where the target is re-armed - and the browser check records every `setTimeout` the page arms and asserts the 5000 ms one is passed to `clearTimeout` once the handler has run: 1 armed and 1 cleared with the change, 1 armed and 0 without it. The served inline script moves from 14,691 to 14,786 B raw and 4,086 to 4,103 B gzip, so the raw cap moves from 14,720 to 14,900 in both `runtime-size-budget.json` and `perf-budgets.json`; the gzip cap stays at 5,280.
- csp: a policy that pins the inline resume bootstrap's hash moves for a page with deferred work. The early-interaction fix in this release changed the bootstrap text for the two deferred variants, with and without `resumeAtLoad`, so their hashes change with it: 14,786 B and 14,810 B where 1.16.3 emitted 13,543 B and 13,567 B. The two variants a page without deferred work emits are unchanged at 5,960 B and 5,984 B, `getBuiltinStyleCspHash()` and `getVideoStyleCspHash()` are unchanged, and `getResumeBootstrapCspHashes()` still returns four sources, so a policy that joins that array only has to be recomputed from the installed version. A policy that pins one of the 1.16.3 deferred hashes now fails the build, and the error names the four hashes this version emits.
- halal: a `halal_config_error` refusal names the file that carries the policy. It said the policy "could not be loaded" and stopped there, which reads as a framework fault when the usual cause is a project with no policy file at all; it now names the halal block in `resux.config.ts/.js/.mjs` and `resux.halal.config.ts/.js/.mjs` beside it, and says that adding or fixing that file resolves the withholding. The gate, the code and the log line are unchanged.

### Changed

- runtime: `showError` now always renders the error page in place in addition to throwing. An app that calls it for a recoverable error and catches the throw to show its own inline feedback will also have its page replaced, and should raise the error through its own UI instead if it does not want that. An aborted client navigation now renders the error page rather than returning silently, so a route guard that aborts shows the app's error page where the reader was.
- test: the provider tests in `tests/deploy-provider-builddir.test.ts` assert that the vercel and netlify function roots carry `server-bundle/index.mjs`, and the deployment check reads the same file in both functions. Removing either provider's copy fails exactly those two tests and nothing else (3 pass, 2 fail); with the copies, 5 of 5 pass.
- compiler: the template-string island check decides from the module's syntax tree instead of a pattern. `{ 'template': ... }`, `{ "template": ... }` and `{ template /* why */ : ... }` are the same property, and all three passed the pattern, so an island that cannot render built with a hole in the page. The check now reads the property name and its string initializer from the parsed module, and parses a .vue island's script blocks too; a `template` property whose value is not a string is not reported.
- compiler: an island written as a template string is a build error, not a warning. Such an island cannot be compiled, so the page ships with a hole where the island should be; a warning is the kind of line a CI log swallows, and the build stops now with an error that names every offending island.
- runtime: a press that lands before a deferred island mounts starts its load. A deferred island now arms `keydown`, `focusin` and `pointerdown`, starts loading on that press, and replays a keyboard press after mount, with a five-second ceiling on the wait. A replayed `pointerdown` produces no click, so a mouse press is still lost, and the armed listeners stop `keydown` and `focusin` from reaching the document.
- cli: `resux preview` says why it rebuilds. A missing or unreadable `manifest.json` still rebuilds, which is the normal shape of a deploy artifact, and the log now names the directory, the error where there is one, and what would avoid the rebuild.
- artifact: the deploy-artifact report names the source maps the deploy step moves out of the artifact, measured through the same functions the script and its test share. On a registry-style install at `2bb23a02` the minimal artifact is 1,599,555 B against a 3,000,000 B budget with one island at 1,998,108 B, 687,689 B and 687,869 B of source maps moved out to `.output/sourcemaps/server`, and none inside either artifact.
- test: the perf report reads every cap from `perf-budgets.json` rather than printing numbers typed into the script, so a raised cap can no longer print the old value beside a check that used the new one.

## [1.16.3] - 2026-12-22

### Fixed

- deploy: a deployed node artifact carries the packages its server bundle reaches at request time. 1.16.2 shipped an artifact whose first request died with `ERR_MODULE_NOT_FOUND` for `typescript`, imported by the halal scanner, so every route of such a deploy answered 500 while the artifact itself measured small: it was small because it was missing packages. The app's own `resuxjs/<subpath>` imports are resolved to real files and named for Nitro's trace, and the packaging walk follows the lazy relative imports inside the framework package, so an app whose route imports `resuxjs/halal` carries the compiler that route needs. Measured on the app that imports the halal API: typescript 9,123,975 B, artifact 34,086,628 B against a 40,000,000 B ceiling.
- deploy: a package kept because the artifact names it brings its dependencies with it. The keep set closed over the graph-kept and declared names only, so `@vue/compiler-ssr` was kept and `@vue/compiler-dom`, which it requires at load, was deleted. It closes over the string-kept names too, and over the dependencies and optional dependencies of everything it keeps, so `sharp`'s platform binary stays with `sharp` instead of being removed as undeclared.
- deploy: a server-rendered island renders in a deployed node artifact. `resuxjs/vue-runtime` and `resuxjs/vue-server-renderer` were never named for the trace and `@vue/compiler-dom` was deleted as build-only, so an eager island served its placeholder at 200 - the page a crawler and a no-JS visitor see. The island renderer's graph is carried (vue and `@vue` 754,517 B) and `@vue/compiler-dom` is off `deploy.buildOnlyDependencies`, because `@vue/compiler-ssr` requires it at request time.
- deploy: the image optimizer is carried when the app uses it. `/__resux/image` is wired for every app, so the build cannot decide by the route: a page or component that calls `useResuxImage` or renders `<ResuxImage>` makes the node deploy copy `sharp`, its own dependencies and this host's one platform pair (20,608,751 B), and an app that does not use the pipeline carries none of it. Calling the route without the optimizer answers 501 with what to do about it rather than a module error.
- deploy: the build-only list no longer deletes a package the request path loads. `@vue/compiler-dom` and `sharp` were both on `deploy.buildOnlyDependencies` while the request path loads them, and the prune trusts that list over its own walk. The rule is written where the list is read: an entry is a claim about the request path and has to be true of it.

### Changed

- test: `test:artifact:serves` serves the artifact the way a host does - the artifact, `.resux`, the framework and only the app's declared dependencies, nothing above it - and requires `/`, a route importing `resuxjs/halal`, a page with an eager island (rendered markup, not the placeholder) and the image route (a real `image/webp`) to answer. It fails on the published 1.16.2 tarball for the release's own reason. The compiler, the vue graph and the optimizer are gated separately at 9,600,000 B, 800,000 B and 21,600,000 B, measured 2026-12-21 on linux-x64.

### Known limits

- On the Vercel preset an island is still served client-only: the build leaves the island's server module as a raw asset whose `.vue` import Node cannot load, and the compiled renderer is not in the function. The node target renders it.
- The optimizer's marker covers `pages`, `components`, `layouts`, `islands`, `app.vue` and `error.vue`. An app that builds the transform URL itself, or wraps `useResuxImage` in `composables/`, `utils/`, `plugins/` or `server/`, carries no optimizer and gets the 501 with its instruction.
- The conditional carry is node-only; the Vercel path keeps `sharp` unconditionally.
- The optimizer ceiling is a linux-x64 figure.

## [1.16.2] - 2026-12-21

### Added

- i18n: the module ships `LocaleSwitcher`, a labelled nav with one anchor per configured locale carrying `hreflang`, `lang`, `dir` and `aria-current`, built from `switchLocalePath` so the default locale's prefix is the module's answer rather than the site's guess. It is a server-rendered anchor, so the switcher is in the HTML before any client JavaScript arrives, and the component is copied into `dist` because the compiler treats a module's component entry as a `.vue` file that has to exist in the published package.
- ai: `framework-map.md` is generated from `src/`, `package.json` and the built CLI's own help output - entry points and their exports, modules with their config keys and declared defaults, every hook name the code dispatches, and the CLI commands - by `scripts/build-framework-map.mjs`, and a CI job regenerates it and fails on any difference. A hand-maintained map goes stale and then reads like documentation while being wrong; what cannot be derived is named in a Left out section rather than guessed. `AGENTS.md` points at it.
- docs: `AGENTS.md` states the rules a change to Resux has to follow - performance and resumability decide every trade-off, pages resume and only a Vue island hydrates, docs must match code and a documented behaviour that does not work is a defect, Halal Core cannot be bypassed or softened, every fix ships with a test proven to fail without it - one page, every line a rule that can be broken, and a link to the file that carries the detail instead of restating it.
- test: `resux dev` starting on a build that fails is covered, including the Windows teardown that signals the process tree with `taskkill /T /F` instead of `kill(-pid)`, and the scaffold cleanup that retries while Windows keeps the directory busy.
- test: the decoded-payload case now also runs against a provider artefact, where the page that ships is `.vercel/output/static/index.html` beside an earlier build's `.output`.

### Changed

- deploy: a deployed function carries what its runtime entry reaches. On a packed tarball in a minimal scaffold `.output/server` goes from 12,253,077 B to 2,547,885 B: the framework's declared runtime dependencies stay, and a library it only uses while building - typescript rode in every function at 23 MB that way - leaves unless the app names it in its own `package.json`. `import('resuxjs/node')` inside the built artifact is about five times faster: 418 ms to 76 ms, median of five runs on one machine with one app. The ratio is the claim, the milliseconds are that machine's evidence for it. It is the import, not boot - server boot to the first 200 is about 500 ms before and after.

- halal: the built-output pass reads the artefact the deploy target wrote instead of the first of `.output`, `.vercel/output` and `dist` that exists. A project that built for node once keeps `.output` beside the `.vercel/output` a vercel build writes, so the pass read the earlier build's artefact and the file that ships went unread; the target now decides, and existence probing is the fallback for a target whose own directory is absent or unknown, recorded in the skips that reach the console line and the signed report with the target it expected and the directory it read instead. On a packed build at 504c416d the node-then-vercel tree was read as `.output` with 64 files and the planted file unseen; the same tree with the target resolves `.vercel/output`, scans 65 files and sees it.
- halal: the framework's own runtime is recognised by the `__resux/` segment rather than a `public/` prefix, and a recorded dependency chunk is compared from `__resux` down. A vercel build copies the same files to `.vercel/output/static/__resux/` and a netlify build to `dist/__resux/`, where both were read as project sources and produced a review requirement nobody can answer.
- test: the parity test that asserts the build guard runs after the `build:finished` hook and before the report guard finds the call by its argument list rather than its whole signature, so a call that gains an argument is still found; the ordering assertion is unchanged.

### Fixed

- cli: `--port` and `PORT` bind the port they name, and a taken port is an error naming it rather than a move to the next free one; only the default port still walks.
- halal: the joined-array finding names the element and the way out. `["a", getName()].join(",")` used to be reported only as an array joined into text with a value the scanner cannot compute, which does not say which element or what to do; the finding now quotes the element and says that making every element a build-time constant folds the join and clears it without a review approval.
- halal: a provider's deployment output is not project source. Nitro writes a vercel build to `.vercel/output` and a netlify build to `.netlify`, outside every folder the content scan ignores, so a provider-target project's previous bundle was read as source, its bundled dependencies tripped the construct analyzer, and the second build in the same tree failed with a review requirement naming files the project did not write.
- halal: the benign-neighbour window stops at a word boundary instead of a character count, so a word that began just past the edge is no longer read as a fragment and a page that says what it means is no longer blocked because of where the count landed. The edge's travel past the window is capped at 40 characters, because with no cap the page chooses the reach: a minified bundle is one unbroken run, and a benign word parked inside it could be pulled in from thousands of characters away. The rule and the window size are unchanged.
- halal: a prerendered page's payload is judged decoded and in document order, so text the file carries as JSON escapes is scanned as the browser will show it. It recovers the `&`, `<` and `>` the framework escapes for the HTML context plus anything a project escaped itself, never text the framework hid, and a payload that is not JSON is skipped rather than failing the build.
- deploy: a source that names no target no longer inherits the previous build's compiled preset. A project built once as vercel with its preset, then switched back to auto with nothing rebuilt, kept the compiled preset as "explicit" and warned that it deploys to vercel and needs a signing secret, for a target the config no longer names; the preset's provenance is now its own field, so the reason says it came from the previous build's compiled config.
- cli: a directory with a config and a `pages` tree but no `package.json` is refused before anything is written, with one sentence naming the directory, instead of binding its port, self-hosting fonts on every rebuild and never answering a request. The guard sits in front of every command that writes: `resux dev`, `build`, `preview`, `start`, `prepare`, `compile`, `deploy` and `check --fix`.
- cli: `resux dev` survives a compile error and serves the compile-error page it already knows how to render, and the compiler refuses a script it cannot transpile with a `ResuxCompileError` naming the file and line, instead of writing the module out and answering the first request with Node's own "Unexpected token" as the body. The error class names itself so the compiler stays out of the CLI's module graph.
- halal: the built-output pass prints one line before it starts, because the tail of every build was a silent stretch that read as a stall.
- compiler: the island template-string warning runs on every build, not only when the project has a `.vue` island - the files it warns about are the ones that are not `.vue` islands, and an app whose only island is a `.ts` file with a template string is exactly the app that never heard about it.
- compiler: the `<ResuxIcon />` warning names the attribute to add, in both its static and bound forms, instead of only saying the placeholder icon will render.

## [1.16.1] - 2026-12-20

### Fixed

- repo: the `node_modules` symlink that 7508a461 added to the repository is removed. It pointed at `/workspace/resux/node_modules`, so a fast-forward pull replaced the reader's installed `node_modules` with a dangling link and nothing resolved until `npm ci` ran again, and every install after that left the tree showing `D node_modules`. `.gitignore` listed `node_modules/`, which matches a directory and not a symlink, so the entry was not ignored when it was added; a bare `node_modules` line now covers both, and a test fails if any tracked path is a dependency install.
- fonts: a family no configured provider has is left to the browser with a warning instead of stopping the build. The scan walks the project's CSS, and for a family that is not a generic or system family it asks the configured providers; when none of them has it, the build used to stop with "Cannot self-host the font family" and a list of ways out. That message argued the page would otherwise request the family from the provider at runtime, which cannot happen when the provider does not have it: the page simply falls back to a system font, which is what it did before the scan existed. A build of a real project stopped on `Liberation Mono` from Tailwind's default mono stack, one family after 1.16.0 stopped it on `SFMono-Regular`. The family is now recorded as left to the browser, the build carries on, and the warning names the family, the file and line, says a misspelled family falls back the same way, and lists how to self-host or ignore it; a family in `fonts.scan.ignore` stays silent, and a build summary line lists what was left. A family the provider does have whose download fails still stops the build. `Liberation Mono`, `Liberation Sans` and `Liberation Serif` also join the system families, so a page that names them produces no warning at all.
- ci: the publish job's tag lookup waits twelve minutes for a version the registry is slow to list, instead of four. On 1.16.0 the framework published under `staging-1.16.0` and the job then failed the step that verifies it, because the registry took four minutes and seven seconds to list the version and the lookup gave up at four: the create package, both installability checks, the dist-tag move and the docs rebuild were skipped, and `latest` stayed on the previous version until the job was re-run. The lookup makes twenty-four attempts thirty seconds apart, and the job timeout covers the longer waits.

## [1.16.0] - 2026-12-20

### Added

- test: `resux inspect --json` and the CLI's version switches are pinned, so their output shape and exit codes are checked rather than assumed.
- test: the packed framework is measured in headless Chrome and its headline sizes are pinned as budgets, so a size regression fails a test instead of being noticed later.
- test: the teleport click-mounts-scope checks wait on their own budget and report the DOM when they time out, so a slow machine no longer reads as a broken mount.
- test: which server-build failures count as island-only is pinned, and the i18n sitemap, page head and delivery report are pinned to the same URLs.
- test: the `--trace-build` asset line is held to its documented shape, and the mutation proof tells its two anchor failures apart.

### Changed

- halal: the translation sample reads the catalogs the project's own `i18n.messages` names - at the top level or on the `resuxjs/i18n` module entry, whose map wins over the top-level one - a path string, a `file://` URL, a loader function or an inline object, resolved the way the i18n module resolves them - instead of guessing at `i18n/` and `locales/`. A project that named its catalogs anywhere else used to get a sample built from a folder the app never loads, with the catalog it does load missing and nothing in the report saying so. The `i18n/` + `locales/` walk now runs only when the config names no sources, and the report says it was a fallback. A source the scan cannot read is recorded not-read with its reason rather than passed over. The report carries the catalogs and the source, and the review evidence hash covers the report, so a review approval signed before this change no longer verifies: that invalidation is intended, because the scan a reviewer approved is not the scan that now runs.
- docs: the default template's fetch-at-load behaviour is stated, and the JS-at-load paragraph moved out of the table so it reads as prose.
- docs(resume-first): the payload block and the error page are documented along with what counts as prefetch intent, the plain 404 line is the `no-error.vue` case rather than every app, and the bootstrap budget the guard enforces is quoted.
- cli: `--no-security-headers` says what it actually covers.
- scripts: the browser scripts name the Playwright install they need instead of failing on the import.
- create: the two nitro build chains that carry advisories are pinned, and the build tree takes the two audit fixes that exist for it.

### Fixed

- deploy: a Vercel build no longer ships the function its own routing makes unreachable, and the prune leaves a partly-broken output alone instead of deleting the only function that exists.
- deploy: a build with no deploy block no longer inherits the previous build's target, and comments and strings are masked before the deploy block is read.
- compiler: a relative `.vue` import resolves to the compiled component instead of a `file://` URL Node refuses at request time.
- compiler: a static icon name that cannot resolve now warns instead of rendering nothing, and a declared package that is not installed says it emits nothing.
- cli: a static build takes back the prerender routes it generated, and `start --open` keeps serving when there is no opener binary.
- icons: a dynamically named icon keeps the component's default size on the server, so the server render and the hydrated component agree.
- fonts: `SFMono-Regular` and `Apple Color Emoji` are treated as system families rather than fonts to self-host, so a scan no longer refuses a project that names them.

## [1.15.3] - 2026-12-19

### Changed

- ci: a publish that stops part-way is finished by re-running it, and the job waits as long as the registry actually needs. On 1.15.2 the framework package published under `staging-1.15.2`, its tarball answered 404 for the whole five-minute staging budget, and the job failed seven minutes after the publish had landed: the create package never published, `latest` never moved, and every re-run failed, because the step that moves the release tag ran only in the run that published the version. The move now runs on every pass and `scripts/guard-release-dist-tag.mjs` decides, per package: the tarball for this exact version must serve for both packages, and the move must not lower the tag. A run that published one of the two is refused until the other lands, a run that published both under staging and died before the move is finished by a retry, and a re-run of an older release is still refused as backwards. Each verify asks the registry which tag points at the version (`scripts/pick-published-tag.mjs`) instead of inferring it from which steps ran, the tag lookup and the tarball check share one bounded budget of twenty minutes per check, and one concurrency group now serializes every stable release, because two versions racing for the single `latest` can each read a forward move and the later write lands the older version. Every registry request and every npm command the job runs is bounded: a request that never answers is abandoned at its bound, an npm command runs under `scripts/npm-bounded.mjs` in its own process group with a wall-clock limit, and a timed-out write is never repeated blindly - the tag is re-read and the outcome reported as landed, not landed, or unknown. A version's existence is read from the registry document rather than from `npm view`, so an authentication error fails the job instead of reading as "not published" and publishing over a version that exists. The job's timeout is the sum of every bounded wait it runs: one hundred and fifteen minutes.

## [1.15.2] - 2026-12-19

### Added

- api: `public-api.json` now publishes which runtime exports are promised. Every export of every package entry point is listed there as documented public API or framework internal, `@internal` marks the framework's own internals, and a contract test fails when an export is in neither list, when a marked name is public or a public name is marked, or when a listed name is no longer exported. A new export goes into that file in the same change that adds it.

### Fixed

- deploy: a Vercel build no longer ships a function its own routing makes unreachable. `config.json` routed `/(?:.*)` to `[...]` before `/__fallback`, so every build carried two identical 73 MB functions and the second could never be reached. The unreachable function and its route are pruned; a project where each function has its own reachable route keeps both. The prune also leaves the output alone when the first catch-all route names a function directory that is not there: an interrupted copy can list both routes with only the second function on disk, and taking the first route on trust deleted the only function that existed.
- deploy: a build with no deploy block does not inherit the previous build's target. With `deploy.target` absent, the build read the compiled config the last build left in the output directory and took its target, so a project built once as static kept building as static after the block was removed, and the diagnostic named `resux.config` as the source of a value the config did not contain. A config file with no deploy block now means no target; the compiled copy answers only for a deploy block whose value is an expression. The block is found and read with comments and string contents masked first, so a commented-out `target` above a live one, a `}` inside a comment or a brace inside a value cannot decide the build. The diagnostic says where the target came from: the config, the previous build's compiled config, or the default.
- compiler: a `.vue` file imported from another `.vue` file's script resolves to the compiled component. A page, a component or a Vue island that imported a sibling `.vue` got a `file://` URL Node refuses at request time with ERR_UNKNOWN_FILE_EXTENSION, so the build stayed green and the page died. Both rewrite paths map the import to the module the compiler produced, and a map entry that is missing fails the build naming both files rather than falling back. A dynamic `import()` of a `.vue` file is refused during analysis with a message saying it has to be imported statically.
- cli: a static build's prerender routes no longer leak into the next build. A static build rewrote the prerender block in `nitro.config.ts` and nothing took those routes back, so a later node build prerendered them too - four routes, measured on 1.15.0. The static build records what it generated in a marker comment, and a build for any other target removes exactly the routes that comment lists, restores `crawlLinks` when the framework turned it on, and leaves hand-written routes and every other key alone.
- cli: `resux start --open` keeps serving when there is no opener binary. The command handed the URL to the platform opener and treated a missing one as a failed start, so a container or a headless machine served nothing at all; a failed open is now reported and the server keeps running.
- icons: a dynamically named icon renders at the size the component renders it at. The server rendered such an icon with no size style at all, and the Vue component then took over with its own default, so every icon whose name is computed changed size on the page - a layout shift, not a preference. Both paths answer with one number, the component's own size default, and a project that set `icons.defaultSize` still wins.

- halal: a source map the built-output pass cannot use no longer weakens the scan. The reader answered "no names" both for "there is no map" and for "this map is over the 400-input or 32 MiB cap", and the identifier blanking treats that answer as "let the project's own sources decide" - a leg that never reads `node_modules`, so every name only a dependency wrote was blanked. The larger the map, the less the scan saw, and a term inside one of those names never reached the rules; nothing in the report or the console said the map had been dropped. A map that exists and cannot be used now leaves the bundle's identifiers alone and the bundle is scanned as it stands, the report names the map and what stopped it under `scanSkips`, and both caps are covered by tests that assert a dependency-written name matching a rule is still seen. A map that is absent, or one whose `sources` is empty - the stub Nitro writes beside `chunks/raw/*.mjs`, where the app's own compiled code lives - is unchanged: the project's own sources decide, as documented. An identifier walk that stopped at its file or character cap, or could not run at all, is named in `scanSkips` too, where before it was only a console line.

- ui: a popover's trigger slot is rendered as given. With a `trigger` slot, `RxPopover` wrapped the slot in a `<button>`, so a store's own button became a button inside a button - invalid markup, and the inner control took the click and the keyboard the outer one documented. The slot is now rendered inside `div.rx-popover-trigger`, which carries the click; with no slot the trigger is still a button labelled "Toggle", so the keyboard behaviour it documents is unchanged.

- node: a ranged request for a public asset answers once. Every ranged request for a public file answered 206 with the right bytes and then logged `[request error] [unhandled] ... ERR_HTTP_HEADERS_SENT` - on Vercel, a function error on every video seek. The cause was worse than a double write: the range answer assigned to `event.handled`, which h3 exposes as a getter with no setter, so the assignment threw and the request fell into nitro's error handler, and it ran in a request hook, which cannot stop a request anyway. The decision now runs in an h3 layer in front of nitro's public asset middleware, so its return value ends the request, and both forms share one decision function. `publicAssetRangeResponse` is exported from `resuxjs/node`.

### Changed

- ci: a publish re-run cannot lower the latest tag, and a staging verify checks the tag that exists. The "point the release dist-tag at this version" step ran unconditionally, so dispatching the publish job at an older ref repointed latest backwards and went green; it now carries the publish step's condition, reads the tag before writing it, and refuses to lower it through a script that compares semver precedence, where an unread tag counts as a failure rather than as absent. Each staging verify picks its tag: `staging-<version>` when the run published the version, the release tag when the version was already on the registry, and it says which it used. The final read-back is deliberately left unguarded: a re-run of an older version after a newer release should fail there.

- ci: the publish workflow passes `--ignore-scripts` to its two npm dist-tag commands, to answer a false-positive S6505 finding from the analyzer. The flag is inert there: a dist-tag edit changes registry metadata and installs nothing.

## [1.15.1] - 2026-12-19

### Fixed

- halal: the report a project generates is signed with the secret the project configured. `resux halal report` wrote the report without consulting `RESUX_HALAL_REPORT_SIGNING_SECRET` and printed "Generated signed report" either way, so a project that set the secret still shipped a report signed with a checksum anyone who edits the report can recompute - and was told it was signed. It signs whenever a secret is configured or authentication is required, refuses rather than writing an unsigned report when authentication is required and no secret is set, and says which signature it wrote. The build's own report is unchanged.

- halal: nothing in a project's config clears a blocked finding. The docs described a setting that allowed a blocked verdict to be served, and no such setting exists: a blocked report is refused by the start guard, the preview guard and the production server guard whatever else is true about the file. The docs say that now, so nobody goes looking for the switch instead of removing what was blocked.

- fonts: the self-hosting warning says what happened and what to do about it. It claimed the scan was off - "self-hosting does not run" - while the scan was running and had found no font files to self-host, so a reader was told to change a setting instead of adding the files. It now states that this build self-hosted no font files, that the page will therefore request them from fonts.googleapis.com, and the one thing to change.

- cli: `resux build` no longer says the build succeeded before it has. It printed "Built N route(s) into <dir>" right after the compiler step, before the Nitro build, the build hooks and the Halal report guard, so a build that then failed had already told the user it worked. The line prints after the last step that can fail. `resux deploy` splits the same claim in two: "Wrote Resux <preset> deployment file(s):" for the files it wrote and "Already up to date, nothing written:" for the ones it found correct.

- deploy: the project's own config decides whether a build is a deployment, not the previous build's copy of it. `resux build` compiles `resux.config.*` into the output directory partway through the build, and the deploy check read that compiled copy first - so a project that switched `deploy.target` to a provider was judged by the target of the build before it, passed the guard without a signing secret, and shipped an artifact whose report nobody can prove was not edited. The source config is read first now; the compiled copy answers only what a source reader cannot, such as a target computed at runtime.

- deploy: a comment in the config can no longer decide whether a build is a deployment. The source config is read as text, and the reader did not know about comments: a `// target: "auto"` left above a live `target: "vercel"` answered first, so the build was judged a non-deployment, the Halal guard did not ask for the report signing secret, and a production artifact shipped with a checksum report instead of a signed one - the failure that reading the source config was meant to close. The mirror over-armed, failing a build for a secret it never needed when the commented-out line was the provider. Commenting out the old line instead of deleting it is what switching providers looks like in a config, so this was the ordinary case rather than a contrived one. Line and block comments are blanked before the block is read and before its braces are counted; string contents are blanked for the count only, so a value holding `//` or `/*` is still a value and a `}` inside a comment or a string no longer ends the block early. The reader is a small comment stripper rather than a config parser, so a regular expression holding a brace inside the deploy block is the one shape it does not handle.

- create: a project can be created under a symlinked path. macOS keeps `/var` and `/tmp` as links into `/private`, so `resux init` refused every project created under the system temp directory: the guard read the path as it was spelled rather than the directory it would write to. The target is resolved before the guard runs, and the guard checks the resolved path. A link that cannot be resolved, and a link below the filesystem root under `--force`, are still refused - emptying a directory through a link is the case that guard exists for.

- ui: the modal has the close button it documents. `RxModal` promised a built-in × beside the backdrop and shipped only the backdrop, which on a narrow screen is a strip around the content, so the dialog had no dismiss control inside it. The button sits at the top of the content, carries the `rx-modal-close` class the docs name and an aria-label of "Close", and calls the same close the backdrop calls, so listeners see one event rather than two.

### Changed

- create: `npm run start` in a scaffold binds loopback, and `start:public` is the all-interfaces one. The scaffold's start bound every interface, on the machine that made the build, where the Halal report's unauthenticated-checksum warning is noise nobody can act on. A host or a container runs `start:public`; the generated Dockerfile uses it, and the deployment guide says which to use where.

- halal: the local warning is one line, and a loopback server does not repeat it. A new project's first build printed a four-line yellow block and its first start printed a second one; both were true and together they read like something was broken before a line of code was written. The build says the same thing in one sentence with the fix and the docs link, and the start warning is dropped only when the server is bound to a loopback address - the default start listens on every interface and keeps it. Nothing about what is checked changes.

- nitro: an in-process build runs from the app root, like the spawned one. The spawned child ran with the project directory as its working directory and the in-process path kept the caller's, so a plugin, the project's config, or a module resolving against `process.cwd()` saw a different directory depending on which path the build took.

- halal: the review request's project sample says what it did not read. It carried the first 100 characters of each file and the first 50 translations, and nothing in it told a reader whether that was the whole catalog or the first page of it - a sample that reads like a description of the project is a verdict about files nobody read, which is why it matters even though it is not on the enforcement path. It now states that it is a sample, that it carries no status, and that nothing in it can allow or block a build, and it names the gaps: per file how many characters the excerpt left out, how many translations were not shown, every path the content scan skipped with the reason for each and a count for those past the 50 it lists, the data files the project owner allowed the scan to skip, and the kinds of file it never contains. In `halal-review-request.json` the key is `projectSample` rather than `projectSummary`, `files[].hasCrypto` is `files[].mentionsHttpsOrCrypto`, and `i18nWords` is `translations.shown` beside its total and the number not shown. The request is written fresh by `resux halal review`, and nothing in the framework reads the old names.

- docs: the accessibility limits are split by what a component is. The README said no component is an accessible widget out of the box, which was wrong for the ones that are: `RxButton`, `RxInput`, `RxTextarea`, `RxSelect` and `RxDatePicker` render native form controls, `RxAlert` is a `role="alert"` region, and `RxSwitch` is a native button with `role="switch"` and `aria-checked`. It now names those, and says plainly that the modal, tabs, accordion, popover, tooltip and dropdown add none of the ARIA or keyboard behaviour their pattern implies.

### Known

- Keyboard before the runtime has loaded: a page that ships no JavaScript installs its client runtime on the first pointer interaction, so a click still works - the runtime mounts during the pointerdown that precedes it. A key press does not install it, so pressing Enter on such a page before it has loaded does nothing until the page is clicked or reloaded. This release does not change that; it is being taken after this one.

## [1.15.0] - 2026-12-19

### Added

- fetch: `$fetch` and `useFetch` accept a `query` option, on the server and in the browser. The keys are merged into the address rather than appended blind: a key in `query` replaces the same key the URL already carries, an array value repeats the key (`?tag=one&tag=two`), and a `null` or `undefined` value is left out, so a filter nobody set does not reach the server as the string `"null"`. Keys the URL carries and `query` does not name stay where they are, and a `#fragment` stays at the end. Before this the option was accepted and dropped: `useFetch("/api/items?keep=yes", { query: { tag: "one" } })` sent `keep=yes` and no `tag` at all, and the same on both sides.

### Changed

- halal: every command now scans the tree the build guard scans. `resux halal check`, the build guard and the dev overlay each read the build directory as if it were project code, so a project whose own sources were clean could show a blocking hit on a file the framework had just written, while `check` on the same project said allowed. All of them exclude the build directory now, so what `check` reports is what the build will decide. The generated output is still scanned by the built-output pass, so nothing that mattered stopped being scanned; what changed is that the same file is no longer judged twice, once as project source and once as built output, with the two answers disagreeing.

- halal: an expression the constant folder could not analyze because it ran out of budget is now reported instead of passing silently. A template or a source expression that hits the expression-count, depth, step, array or output budget leaves a single deduplicated finding naming the reason, which routes the build to review. A string split across a concatenation - `"ri" + "ba"` - is exactly what this catches: the raw parts read clean and only folding sees the whole. This makes the gate stricter: a project that built green before may now ask for a signed approval, and the approval is the way through. The depth budget also moved from 40 to 200 after measuring: the framework's own cloudflare output folds to a depth of 108, so 40 refused the framework's own deploy, and anything still past 200 is reported the same way.

- halal: the segmented word analysis reads the whole input. It used to skip any text over two million characters and any token over forty, so a long unbroken run of letters was never segmented and a guarded term buried inside one was never found. It analyzes the full input with a bounded matcher now, which measured at no cost on a real minified chunk. This makes the gate stricter: a project that read clean because a term sat inside a long run can come back for review.

- halal: with no source map beside a bundle, the project's own sources now decide which names a person wrote. The built-output pass reads the project itself - pages, components, server, plugins, utils, config files - and blanks only the identifiers that occur in none of those sources and in none of the bundle's recorded inputs, so a name either record carries keeps its place in the scan and the map becomes a second opinion rather than the only record. The bundle's own chunks are where this matters: Nitro fills `sources` for index.mjs and leaves it empty for the chunks/raw/*.mjs stubs, and the app's compiled code lives in those stubs, so a coincidence in one of them used to refuse a build with nothing to appeal to. This narrows the scan in that one case, and it is the direction the rule already takes: blanking a name nobody wrote is the point, and scanning the whole bundle was the fallback.

- halal: a project's size no longer decides its verdict. The identifier walk stops at a file count and a character count so a pathological tree cannot run forever, and a walk that stopped at either cap is now discarded the way an unreadable source is - the map decides alone and the report names the cap that stopped it - instead of being treated as an unread project that needs a signed approval. The caps themselves moved to 50,000 files and 256 MiB, far above a real project, so the cap is a backstop rather than a limit anyone meets. This makes the gate looser for large projects and changes nothing for a project under the old caps.

- halal: the second opinion no longer answers from part of the evidence. When the findings need more distinct excerpts than fit in one request, or one excerpt is too long to send, the check reports that it could not run rather than asking the model about a subset - a verdict from a sample is a verdict about the sample.

- halal: the report now names what the content scan did not check. Paths and spans the built-output pass excludes - generated names it blanked, blobs it could not decode, the paths it skips - are listed with the reason for each, in the terminal summary and in the report's own section. The section says plainly that an excluded row was not inspected or cleared, so a clean verdict cannot be read as covering text nobody read.

- halal: the verdict built from a sample of the project is gone. The classifier used to summarize a few files, ask the model about them and let that answer decide the build; it no longer does, so a build is decided by what the scanner read rather than by a judgement about a sample of it.

- fonts: a font file the scan could not inspect is named instead of skipped. When a directory or file the scan walks cannot be read, the build says which path it missed and why, so a font that was never checked is visible rather than silently absent from the report.

- cli: the `--trace-resume` and `--trace-routes` switches are gone. They were accepted and did nothing - they set a flag no code read - so an invocation that passed one now fails instead of pretending to work. Use `resux inspect bundles` and `resux inspect routes`, which print what the switches were named after. Nothing that worked stops working: the switches only ever changed the exit status of a typo.

- build: the refusal messages that name a font or build option now name the configuration shape that exists. They said `fonts.scan.onLicenceMissing` and `fonts.autoScan`, which is not how either is set; they say `scan.onLicenceMissing` and `autoScan` in the `resuxjs/fonts` module options in `resux.config.ts` now, and the same for `scan.ignore`.

- deploy: one deployment guide, written by the generator, for every preset and every scaffold. The scaffold shipped its own `DEPLOYMENT.md`, `Dockerfile` and `.dockerignore` while `resux deploy` wrote different ones, so deploying a fresh scaffold refused its own project's files and two documents answered one question. One module owns all three now, the guide covers Node, Docker and Nitro whichever preset is deployed, and a scaffolded app writes those same files - so a fresh scaffold deploys with no flag.

- deploy: a file that is already correct no longer needs `--force`. The generator refused every existing file before comparing it, so a project deploying twice, or a built app booting on a read-only root, was told to re-run with `--force` for files that were already exactly what the preset writes. The comparison runs first now: nothing differs, nothing is written, no flag needed. A file that differs is still refused by name.

- deploy: `resux deploy` names its own rule when it refuses. The message credited `RESUX_HALAL_REPORT_SIGNING_SECRET` or `RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED` for a requirement that `deploy` makes itself, so a person with neither set went looking for a variable nobody had set. It names `resux deploy`, the rule, and the remedy for it.

- cli: `resux check` warns about the Halal report signing secret a production build needs. When the project's deploy target resolves to production, `check` prints a warning if `RESUX_HALAL_REPORT_SIGNING_SECRET` is unset, and a different one if it is set but shorter than 32 characters, naming the target and the reason it was read that way; when the target cannot be resolved at all it says that instead, because silence there would read as nothing to check. The rule itself is unchanged and the build still enforces it - this only states it earlier, where a person runs `check`. It stays quiet under CI, where the build's own failure is the message.

### Fixed

- ui: a popover's trigger is a button, so it can be opened from the keyboard. It rendered a `div` with a click handler, which has no role and no tab stop: a keyboard user tabbed past the popover and a screen reader had nothing to announce as the control. It now renders `<button type="button">`, which is what the docs already promised, and the click behaviour and the default text are unchanged.

- ui: a rejected verification code hands focus back to the code field. The docs promise that `status="error"` returns focus so the code can be re-typed, and the component switched to its error phase and left focus where it was, so on a phone the field that had just said the code was wrong had to be found again with the mouse.

- ui: the two styling hooks the docs name now exist. The accordion page says the open state adds `open` to the root, and the dropdown page says styled markup uses `rx-dropdown-trigger`; neither class was rendered, so CSS written against either one matched nothing. Both are on markup that was already there, with no extra element and nothing added to the runtime payload.

- ui: no UI control submits the form it is in. A `<button>` with no `type` is a submit button, and four of the package's controls are not form actions - an accordion's disclosure header, an alert's dismiss control, the default `Menu` button a dropdown renders inside its trigger, and a tab selector - so inside a form each of them submitted it, and dismissing an alert lost the form's contents to a navigation nobody asked for. All four are `type="button"` now; the dropdown's trigger itself is still the `div` it was, and it is the button inside it that changed. `tests/ui-form-buttons.test.ts` pins the five cases - the accordion header, the alert's dismiss button, the dropdown's default button, a tab button, and a guard that `RxButton` and `RxSwitch` still do not submit - each inside a form.

- resume: a server slot survives the first refresh of a child's props. The slot was kept on the first child update and dropped on the first prop refresh, so a page that re-rendered its child with new props lost the server-rendered slot content on the way.

- runtime: a tablet is no longer also a phone. `$device.isMobile` answered true for an Android tablet, whose user agent carries "Android" and no "Mobile", and for an iPad, whose user agent carries "Mobile", so a phone layout was served to a tablet. The tablet answer is decided first now, and the browser's copy of the user-agent parse makes the same decision as the server's, so server render and hydration agree.

- halal: `resux halal submit-review` creates the directory it writes into. On a project that had never been built it died with `ENOENT` and a Node stack trace, because the request was written into the build directory without creating it. It creates the directory the same way the report already did.

- halal: `resux halal verify-review` says what it verified. It printed "Review approval verified successfully" for a project whose status was allowed - no approval file, nothing to verify - so the one line a person reads to decide the project is signed off claimed a check that never happened. It now says the project needs no approval and names its status, and still reports a verified approval when there was one.

- budgets: `npm run report:runtime` refuses a missing limit and an invalid measurement. A budget file that dropped one of the nine required limits passed, because a limit that is absent has nothing to compare; a metric that was zero, negative or not an integer was compared anyway. Both are failures now, named one by one.

## [1.14.1] - 2026-12-18

### Fixed

- halal: a hit inside a name the minifier invented no longer asks for review. The built-output pass reads the source map the build writes beside each bundle, which lists the modules that bundle was made from, and an identifier that occurs in none of them is a name nobody wrote: it is blanked before the rules read the text, in place and at the same length so every reported offset stays where it was. A name the project or a dependency did write occurs in one of those modules and is judged exactly as before, and a string literal is never a name. 1.14.0 stopped excusing generated names because a name composed to slip a term past the scanner and a minifier's name looked the same; the bundle's own inputs tell them apart, so the rule keeps the composed name and drops the coincidence. When the inputs cannot settle it - no map, an unreadable map, a source that does not resolve, more than 400 sources or 32 MB of source text - the verdict is what it was. Client chunks carry no map today, so a coincidence in one of them still refuses a build; closing that needs the build to record the same provenance, which is separate work.

- icons: a built-in icon whose set draws an outline is drawn as an outline, and a colour no longer fills it. The built-in table parsed every row as a name and a path with no fill and no stroke, so every renderer defaulted `fill` to `currentColor`: `<Icon name="gg:mouse" />` came out as a solid pill where its set draws an outlined mouse, and a `color` prop made it a pill again on the server while the client kept the outline. The seven rows whose sets draw outlines - css.gg, iconoir, Lucide, Solar's linear and outline styles, Phosphor's thin weight, svg-spinners - now carry `fill="none"` and a stroke in `currentColor` at the weight their set draws at, a colour reaches an outline through its stroke, and the paint is resolved in one place that the Vue component, the server renderer, the build-time transform and the css mask all read, because the transform and the css mask had been dropping the stroke. A tag carrying a prop the inlined markup cannot reproduce - `color`, `title`, `unstyled`, `style`, `loading`, `lazy` - now stays a component instead of being inlined with that prop silently gone. `tests/icons-builtin-paint.test.ts` and `tests/icons-colour-and-mask.test.ts` pin the glyph attributes.

- icons: css mode no longer paints a solid square in server-rendered HTML. The server wrapped the mask's data URI in single quotes while the URI's own attribute quotes are single quotes, so the declaration ended at the first attribute and was dropped: the span painted as `background-color` with no mask at all, which is what 1.14.0 does for every icon in css mode. The server and `css-mode.ts` now build that url through one helper, so the two cannot disagree again.

## [1.14.0] - 2026-12-18

### Changed

- halal: a build can now stop for review on a name the bundler generated, and that is deliberate. The built-output pass no longer excuses a hit because it sits inside a name a minifier chose: a generated name and a name composed to slip a term past the scanner are the same artifact, and the terms involved are the short ones, so a rule that excused one excused the other. A bundle whose generated names, or whose leetspeak-normalised names, happen to spell a term now asks for a signed approval instead of passing. That is the price of not excusing a short needle, and it is the side of the trade this release takes. The same pass also stops looking silently: every occurrence in every variant and every matched file now decides the verdict, the offset it prints is the offset in the file, and when it prints only part of a long report it says how many hits it counted and did not print.

- halal: content the scanner cannot inspect is now a review finding rather than a clean verdict, so a project that built green before may now need a signed approval. A long base64 run outside a `data:` URI is decoded when it reads as text and replaced with a placeholder when it does not; the placeholder used to end the story, so a file whose only content was such a run was reported clean although nothing had read its bytes. It is recorded like an undecodable `data:` URI already was: `review_required`, naming the file and the shape the bytes arrived in, and one signed `halal-review-approval.json` lets the build through. The status is `review_required` and not `blocked` because nothing was matched - the content simply was not read. A project that does not want the finding can keep the blob out of the scanned folders or remove it.

- create: a scaffold pins `vue-tsc` to an exact version instead of a caret range (this shipped in 1.13.4). A scaffold created before that took whatever npm resolved, and in the minutes after a `vue-tsc` publish that was a version whose dependency was not on the registry yet: `npm install` failed with `ETARGET`, then `E404` on the tarball, and nothing in the message pointed at a dependency the user had not chosen.

## [1.13.4] - 2026-12-18

### Fixed

- start: `resux start` and `resux preview` serve the precompressed copies `compressPublicAssets` writes, which Nitro's own server has always done and the CLI's production server did not. It read the plain files from its own trees - `.resux/client` for `/__resux/**`, the app's `public/` and `assets/` for everything else - while the `.br` and `.gz` copies land only in `.output/public`, so `npm run start` sent the runtime chunk as 185,878 B where a deploy sent 50,468. Brotli first and then gzip, `content-type` from the original name, `vary: Accept-Encoding` on the encoded and the plain response alike, the plain file for a request that carries `Range` because a byte range is a range of the file on disk, and the plain file in dev, where the sources the server reads are not what the last build compressed. `scripts/test-templates.mjs` builds a project, starts `resux start` and reads the headers it answers with (`assertPrecompressedAssets`), and `tests/precompressed-asset-negotiation.test.ts` pins the choice between the copies.

### Documentation

- readme: the chunk sizes the previous entry quoted came from one local build rather than from an install a reader can reproduce, and they were 1,395 B off what 1.13.3 ships: 187,273 / 58,763 / 50,857 against 185,878 / 58,394 / 50,468. The cause is the minifier, not the framework. The published 1.13.2 and 1.13.3 chunks are byte-identical, and the larger figure came from a build run by this repository's own checkout, whose lockfile pins Vite 8.4.2 where an app install resolves 8.4.4: on one app with only the Vite version changed, 8.4.2 gives 187,273 / 58,763 / 50,857 and 8.4.4 gives 185,878 / 58,394 / 50,468. The line now gives what a fresh default-template build produces (185,878 B on disk, 58,394 B gzipped, 50,468 B brotli, about 182 KiB), names Vite 8.4.4 as the toolchain it was measured on, and tells the reader to measure their own build because the resolved Vite version moves the number. It also stops saying "the built server" sends the brotli copy without naming which server: `node .output/server/index.mjs` sends it, and since 1.13.4 so does `resux start`.

### Changed

- publish: the docs site prints the version npm serves, and it only learns a new version when its Pages workflow runs - on a docs push, on its daily rebuild, or on a manual dispatch - so three releases in a row shipped a site naming the version before them. A `rebuild-docs` job in the publish workflow now dispatches that Pages workflow in the docs repository after a publish that succeeded, and says so in a warning instead of failing the release when its `DOCS_REBUILD_TOKEN` secret is not set.

## [1.13.3] - 2026-12-17

### Fixed

- build: a deploy carries the packages the server imports and no longer the build toolchain. The build resolves the app's own Nitro from the app root, and that module is reachable from the server bundle - an app's Nitro handler imports `resuxjs/node` - so the deploy tracer followed the resolution and copied the app-root nitropack with its whole tree: @esbuild's 11 MB platform binary, the rollup plugin set, @vercel/nft. In 1.13.1 and 1.13.2 a server bundle shipped that tree; it now ships the 14 packages the server actually imports. The package name is now assembled at run time, so the resolution and its behaviour are unchanged and there is nothing static for the tracer to follow. `tests/deploy-artifact-carries-no-build-toolchain.test.ts` builds the default template on a flat install and fails if the artifact carries @esbuild, esbuild, rollup, @rollup/*, @vercel/nft or nitropack, or more than 20 packages.

### Documentation

- readme: the sentence about what client work costs quoted `npm run report:runtime` and its numbers, 189,494 B minified and 60,524 B gzipped, and a scaffolded app has no such script - its scripts are build, dev, inspect, prepare, preview, start, test and typecheck - so the reader was sent to a command that answers "Missing script", and the figures came from the repository's own measurement rather than from the chunk a build writes. It now names the file `resux build` writes, `.output/public/__resux/chunks/runtime-client-*.mjs`, with the sizes measured on the default template's build: 187,273 B on disk, 58,763 B gzipped and 50,857 B brotli, which is what the built server actually sends a browser that asks for it. (#785)

### Tests

- a middleware abort that carries a 500 and a message is pinned now: the framework's error page shows the reason phrase and never the message, which is the half of the withholding rule the thrown-error case did not cover. (#782)
- a copied `.resux` is rendered in a fresh node process whose app root cannot see vue, so an island whose server chunk named vue - bare, or by an absolute path into the build machine - fails there instead of shipping as an island that only renders client-side. (#783)

## [1.13.2] - 2026-12-16

### Fixed

- build: a project installed by a strict installer - pnpm, or any layout that keeps the framework's dependencies under the framework rather than at the app root - now builds. The `nitro.config.ts` the framework writes into the app root imported `nitropack/config`, whose export carries only an import condition, so the CJS resolution Nitro uses failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`; it now imports `resuxjs/nitro-config`, a subpath that resolves through the app's own framework install and returns its argument, as nitropack's helper does, and a config the framework generated earlier is moved onto it only when its first line is exactly the line the framework writes. `npm run test:isolated-installer` is the CI job that now covers this: it packs the framework, scaffolds the default template, installs it with pnpm, asserts the app root cannot see nitropack or vue, builds, serves, and asserts the island's markup is in the response. (#772)
- islands: the server chunk of a vue island no longer carries an absolute path into the build machine's `node_modules`. The first attempt at the strict-installer half let the bundler resolve bare `vue`, and Vite's SSR build externalised it after the alias resolved it, so the chunk pointed at a path that exists on the build machine and nowhere else: a deploy that ships `.resux` without `node_modules` served the island client-only, silently. The chunk keeps vue external and has its specifiers rewritten on the way out instead - `vue` to `resuxjs/vue-runtime`, `vue/server-renderer` to `resuxjs/vue-server-renderer` - both subpaths that re-export the framework's own vue and resolve from the app root in every install layout. (#774)
- runtime: an app with no `error.vue` answered every error - a mistyped URL, a page that threw, a refused navigation - with one unstyled line of text on white and no way back. The framework now renders its own page for those cases: the status, the reason phrase, the message a 4xx is allowed to show, and a link home. It is self-contained, one style block and no script or external asset, so a strict CSP has nothing to block, and it follows the same withholding rule as an app's own error page - a 4xx keeps its message, a 5xx shows the reason phrase, development keeps the stack. (#775)
- runtime: that page goes only to a client that asked for one. A request that names `text/html` in `Accept` gets the page; anything else keeps the body it had before the page existed - one line of plain text, or JSON when the request asked for `application/json` or its path is under `/api`. A script that sends no `Accept` header, or `*/*` as curl and `fetch` do, still reads text rather than markup. (#775)
- client: a transition group paired the children it had with the children that arrived by reading each child's key back out of the DOM, first from a `key` attribute and then from `data-key`. Anything that rewrote a block's children - an island, a raw HTML patch - took the attribute with it and turned keyed reuse into a remount with nothing in the log. The keys now travel in the payload, recorded per block under the identity the block wrapper already carries, and no `key` or `data-key` attribute is written by the server or the client. A rewrite of the children cannot take the keys away because they were never in the markup. `v-if` blocks record theirs too. (#778)

### Changed

- ci: a release refuses when the newest green macOS portability run on main is more than seven days old. Before, only a red run stopped it, so a nightly that stopped reporting left releases passing on a green of any age while the workflow claimed a seven-day rule. The nightly is the only thing that runs this code on macOS. The bound sits above the scheduler's own delay - the two scheduled runs so far were delivered 19h53m and 11h9m after their 03:00 UTC cron, both green - so a late nightly never stops a release and a dead one does, with a refusal that names the run, its age, and the dispatch that fixes it. (#780)
- ci: the browser harness installs the framework from the tarball `npm pack` writes and links every other package out of the repository's own `node_modules`, instead of running a fresh `npm install`. A fresh install resolved every dependency again against the live registry, so an upstream publish could redden main with no change here: on 11 Dec a `bare-fs` release and a 404 for its tarball failed five CI steps inside four minutes while the jobs that run `npm ci` stayed green. The harness contacts no registry at all now. (#777)

### Tests

- a source-slice test now asserts where the slice ended, not only what it contained. Two tests cut a checked-out source file at the next `\n}` and asserted properties over the result, which a slice that ran to the end of the file, or one brace past the block, satisfied just as well. Both go through `extractSourceBlock`, which normalises line endings and ends the block at its closing brace, and each asserts the block's shape: one `export ` line and two lines starting at column 0. (#773)
- the guards that a refactor could delete with the suite still green are pinned by tests that fail when the guard alone goes: a middleware abort that carries a status and no message shows that status's reason phrase rather than a fixed string, in the HTML page and in the JSON body; and a scope resumed by a global-state refresh during a navigation no longer leaves its record under an id the page that arrived owns, which showed the departed page's state in the arrived page. A `middlewareSelfRedirect` branch in `handleRequest` that called `serveErrorDocument` with the arguments the branch below it passes was removed. (#779)

## [1.13.1] - 2026-12-16

### Changed

- build: the Nitro a build runs is resolved once, before either build path, and its major version is checked against the framework's own. On a project that has its own `nitropack`, the build now runs that copy - the one that loads the app's Nitro config - instead of the framework's, which is the two-install boundary that failed as `Cannot resolve "<framework>/node_modules/nitropack/dist/runtime//meta" from "<app>/node_modules/nitropack/dist/core/index.mjs" and externals are not allowed!`. The check runs on every build, including the ones that register no module route and keep the Nitro CLI spawn, so a hoisted or plugin-provided Nitro on a different major is refused there too, with both versions named. A manifest with no readable version is named in a warning instead of being refused, and a manifest that exports no ESM entry for `.` is reported instead of being replaced by the framework's copy in silence. (#759)
- ci: a dispatch can name the version it is moving `next` to, so the dist-tag job can run for a release whose tag predates the job. GitHub runs a workflow file from the dispatched ref, so a dispatch at the v1.13.0 tag found no such job and a dispatch at main failed the tag assertion; the tag could not move either way. A dispatch from the tag keeps the assertion unchanged, and a branch dispatch must name a version that equals `package.json` at that ref and that already exists on the registry for both packages. (#760)
- ci: the dist-tag job waits for the registry to serve the tag it just moved instead of reading it once. A release moved `next` on both packages, listed it correctly inside the job, and then failed its own read-back on a replica that had not caught up, turning a good release red. The job now polls both packages for up to two minutes, prints npm's own error when the registry cannot be read at all - which is not the same as a tag that did not move - and still exits non-zero when the tag genuinely never arrives. (#761)

### Fixed

- dev: `resux dev` aliased `vue` to the CommonJS build that loads `@vue/compiler-dom` and registers the template compiler, so the dev client carried the compiler into the browser and a component that renders from a runtime `template` string worked in dev and failed in the production client, which aliases the runtime-only ESM entry. The dev server now resolves `vue` through that same entry, so both paths pick one build. (#762)
- compiler: the server-handler helper diagnostic read h3 from the directory the build was started from rather than the app root, so a build started from a monorepo root or a parent project read that install's exports and stayed silent about the names the app's own h3 provides - which the developer then met as a `ReferenceError` and a 500 at request time. The app root is threaded through to the diagnostic. (#766)
- compiler: the same diagnostic switched itself off in any install that keeps h3 out of the app root, pnpm's store or a strict installer, because an empty candidate set returned before the loop. The app's own h3 is still read first; when it cannot be resolved the framework's own copy answers, the fallback the build already gives Nitro resolution. (#765)
- runtime: a client runtime chunk that failed to import - a wrong URL, a 404, a CSP that blocks it - or a resume that threw left the page exactly as the server rendered it, every interaction doing nothing, with nothing in the console, because both load paths in the resume-first bootstrap ended in an empty catch. Both now warn once per page, naming the runtime URL and the page CSP as the things to check. One warning, not one per click. (#767)
- dev: `resux dev` accepted a server module importing `?raw`, `?inline` or `?worker`, which the production server bundle refuses through `serverAssetQueryGuard`, so the refusal arrived at build time instead of while the code was being written. The four server-side module compilers now raise the same sentence the build raises, from the same constant and the same helper. A client-only module's unused server source is left alone, so the error still names the page rather than that file. (#768)

### Tests

- the client engine probe harness fails when a probe asserts nothing. `expectAllPass()` asserted that the list of failed probes was empty, and an empty list is empty whether the probe body ran six assertions or none, so a probe gutted into an early return turned its file into a test that asserts nothing while CI stayed green - 55 of the 57 files that use the harness rely on it alone. (#763)
- the fixture build check is gone rather than kept as a step that could not fail. `npm run test:fixtures` walked `tests/fixtures`, which has never held a project, and exited 0 without building anything; it is out of the quality chain, and its script, npm entry and guard test went with it so no check remains that nothing runs. (#764)

### Dependencies

- the tree after these bumps: `fontless` 1.4.1 with `fontaine` 1.1.1, `@types/node` 24.19.5, `typescript-eslint` 8.75.0, `vite` 8.4.2, `tsdown` 0.23.10. (#720, #718, #719, #717, #769)
- each lock was recut on the main it landed against rather than rebased, and each was checked with `npm ci` under npm 10.9.9, the version the windows-latest Node 22 job uses, and npm 11.19.1, the version `packageManager` pins. (#720, #718, #719, #717, #769)
- rolldown: `tsdown` 0.23.10 moves its bundler to 1.5.0, which hoists, so `node_modules/rolldown` is 1.5.0 and tsdown uses it; `vite` 8.4.2 wants `~1.4.0` and keeps a nested copy, and the 1.3.4 generation is gone from the lock. The build output changes by one byte in `dist/compiler/implementation.js`, a removed backslash before `$fetch` inside a string that reads the same at runtime. (#717, #769)

### Documentation

- the README now states the bootstrap budgets the build actually enforces, and what client work costs. The bootstrap line named 14 KiB raw and 5 KiB gzip as worst-case budgets and stopped there, which invited a reader to reproduce a figure the build does not print; it now names the enforced 14,720 B raw and 5,280 B gzip, `npm run check:runtime-size`'s current worst case of 10,657 B raw and 4,837 B gzip with the 4,063 B of raw headroom that leaves, and the unminified inline script a page with deferred work carries, 13,543 B raw and 3,763 B gzipped, as a separate measurement the budget does not cover. The paragraph on what counts as client work now says what it costs - the runtime chunk at 189,494 B minified and 60,524 B gzipped, about 185 KiB - and which markup pulls it at load, a teleport or an image component, while a static `<Transition>` sets no eager marker and still ships no JavaScript. It also records that `next` tracks `latest` rather than a prerelease channel and sends the reader to the live dist-tags for the versions, so the line names no version and cannot go stale in the publish that ships it. (#770)

## [1.13.0] - 2026-12-15

### Fixed

- halal: the build no longer inlines a module the content scan never read. A page importing `../shared/label`, with `shared/label.ts` a symlink out of the project, or a page importing a file from a folder the project's `.gitignore` excludes, built cleanly, shipped that file's text in the client handler and the server bundle, and the report said `allowed`: content the scan never read, called clean. The build now stops with one sentence naming the importer, the specifier as the project wrote it, and the reason, for example `[resux] pages/index.vue imports "../shared/label", a module Halal Core does not scan: it resolves outside the project root, through a symlink.` It closes with what to do about it: move the file into the project and out of an ignored folder, or import it from a path the scan reads. `resux dev` fails the request with the same sentence, so a dev verdict never says allowed for a file the build refuses. A package is not subject to this guard - a bare specifier, or a resolved path inside a `node_modules` directory, is judged by the dependency scan - so `npm link`, pnpm, workspaces and packed tarballs keep building. (#753)
- halal: the content scan follows a symlink whose real path stays inside the project and reads what it points at, once per real path however it is reached, even when the target is gitignored, because the build ships an imported module regardless of `.gitignore`. A link that leaves the project is recorded as a skip with the reason `symlink` instead of being dropped in silence. (#753)
- halal: a file past the 2,000,000-character analysis budget was reported clean having had none of its run-time-built or assembled strings inspected, because the construct check and the constant folder returned an empty list with no record. A caller that takes findings now gets one naming the file and the budget, which the rules turn into `review_required`. The file is still scanned as text, and a caller with nowhere to record the reason keeps the old fallback rather than stopping a scan on a size limit. (#753)
- halal: a directory that merely looked like a build output could supply the policy the build enforces. A project at `<root>/apps/server` with an `index.mjs` and a static `config.mjs` was read as a deployment, so the project's own `resux.config` and `resux.halal.config` were never read and a laxer policy was enforced with no warning. A build now records provenance beside the compiled config it writes - app root, build directory, and a hash over `config.mjs` - and a directory is read as a deployment only when that record is there and the hash still matches. A declared build directory with no marker is read with a warning that names it, and a build that cannot write the record does not ship. (#753)
- config: `halalAI` and `projectType` in `resux.config.ts` are recognised keys. The warning that fired for them said the policy "is ignored and the scan runs on the defaults" and told the reader to move it, which was not what the code did: `loadProjectPolicy` merges both from the main config and the build folds the result into the config it ships, so a policy set there was read and did reach the deployment. A `resux.halal.config.*` file still takes precedence when one exists. (#754)
- aeo: `llms.txt` listed every route in the manifest while `sitemap.xml` honoured `seo.include` and `seo.exclude`, so one build could offer a reader `/cart`, `/checkout` and `/account` while its sitemap left all three out. Both files are built from one rule now, `src/core/indexability.ts`, and the route list behind `llms-full.txt` follows it too. On a seven-page project with `seo.exclude: ["/cart", "/checkout", "/account", "/lab/**"]`, `llms.txt` listed all seven routes before and lists `/` and `/about` after, which is what the sitemap lists. (#755)
- lockfile: the committed lock carried rollup 4.71.0 while the ranges in `package.json` resolve 4.71.1, which npm 11 accepts and npm 10 does not: `npm ci` stopped with `EUSAGE ... lock file's rollup@4.71.0 does not satisfy rollup@4.71.1`. That was the windows-latest Node 22 job red on a release whose every other job was green. The lock is written by `npm install --package-lock-only` under npm 10.9.9; 27 entries moved, all of them rollup, and nothing else in the lock changed. (#752)

### Changed

- halal: every path the content scan skips is recorded with its reason - `gitignored`, `generated output`, `node_modules`, `version control` or `symlink` - in `halal-report.json` inside the signed payload, so a skip edited out breaks the signature, and in a section of `halal-report.md`. Which paths are skipped and the verdict are unchanged: what changes is that a folder the scan never read no longer looks the same in the report as a folder it read and found clean. (#753)
- halal: the transpiled config module is written to a `randomUUID()` name instead of `Date.now()` plus `Math.random()`. The file is written into a directory the project owns, so the old name let another process on the machine choose the file the loader would import as the project's policy. The temporary module is removed once the config has loaded. (#753)

### Tests

- aeo: `tests/aeo-seo-indexability-agree.test.ts` runs the real seo and aeo modules against one config and one page list and asserts that the two files they write name the same paths, so the next change that makes them disagree fails there. (#755)

## [1.12.2] - 2026-12-15

### Fixed

- create: a fresh `default` app no longer fetches the client runtime before the first interaction. Both of its plugins counted as client plugins because of their file names, so `hasEagerClientRuntimeWork` treated them as client work on every page and the served HTML pointed at `/__resux/runtime/runtime-client.<hash>.mjs`, a 1,298 B re-export shim whose chunk is 58 KB gzip (measured on a freshly scaffolded `default` app at 8ff9c6e). The plugins are `.server.ts` now, and the starter island declares `trigger="visible"`, because an island's trigger defaults to `immediate` and an immediate island is eager client work too. (#746)
- create: `--features` was accepted and then dropped on the `minimal` template, which returned before the feature files were written, and its summary named `tests`, `server-api`, `tailwind` and `package-compatibility` while the project had none of them. Every template now runs the same feature step. (#746)
- create: the wizard's summary called the template's own features a selection the user had made, and a "no" to a feature the template ships put it back, because the answers were merged with those defaults a second time. The summary now names the template's share and the flag's share on their own lines. (#746)
- create: Ctrl+D at any prompt ended the run with `AbortError: Aborted with Ctrl+D` and a Node stack printed over the prompt. It now prints `Cancelled.` and exits 1, and because every prompt runs before the target directory is touched, nothing is created. (#750)
- create: an error from the creator, such as an unknown flag, a template that does not exist or a directory it refuses to empty, reached the terminal as an unhandled rejection with a stack under it, from all three entry points: `resux init`, the standalone bin and the published wrapper. Each prints the creator's message once and exits 1. (#750)
- prerender: the warning for a hand-written route in `nitro.config.ts` that no page answers printed only when `deploy.target` was `"static"`, so a project prerendering through a static preset on a host, or prerendering while building for node, was asked for the same routes and told nothing. It now prints for every target, one line per route, saying whether the pages that exist carry a locale prefix or nothing answers the path at all. (#691)
- cli: `npm run start` printed "Resux preview server running at ..." because start and preview share one server. The banner names the command that was run, so start reads as the production server it is. (#747)

### Changed

- package: `CHANGELOG.md` is in the published files now. The README pointed at a changelog the tarball did not ship. (#747)

### Documentation

- readme: `full` is named as the one starter that is not resume-first, and the sentence says the cause is the two client plugins it ships, not its island: the island's trigger is `visible`, so a reader who deferred it would have changed nothing. The README and the scaffolder's `full` row say the same words and a test holds the two together. (#748, #749)
- readme: two figures the `full` sentence arrived with are gone rather than published unmeasured. A freshly scaffolded `full` app does not build here without its dependencies installed, `tailwindcss` among them, so what a real `full` page fetches is not something this repository can produce on its own. The claim that matters stands without them: `full` fetches the runtime and `default` does not. (#748)
- readme: what counts as client work is written down, in the README and on the resume-first page, and a test reads the paragraph out of both files and requires them to match. A resumable event handler, a deferred enhancement or island, lazy media, a teleport, client middleware or a client plugin; a client plugin counts on every page, and a `.server.ts` name is how a project keeps a page script-free. (#747)
- readme: the links to `CHANGELOG.md`, `docs/resume-first.md` and `LICENSE` are absolute, because the README is also the npm package page, where a relative link resolves against the registry and goes nowhere. (#748)
- readme: the version statement no longer carries a number that can go stale, and a Halal Core section gives the report-signing fix a fresh build warns about: one secret of at least 32 characters, the same value for build and start. (#747)
- create-resuxjs: a row per template, per feature and per flag, compared with the creator's own lists by a test, so a template or feature added without a row fails in CI. (#746)

### Tests

- ui: nine cases pin the exact class attribute for `RxPopover`, `RxTooltip` and `RxDropdown` in unstyled and styled modes. Six of the nine fail against the source before #731, including the unstyled cases that rendered `class=""`; the three unstyled cases with a consumer class pass on both, which is the point of them. (#733)
- errors: a 5xx message is withheld from the response, including `showError`'s string form. (#745)

## [1.12.1] - 2026-12-14

### Changed

- build: `build:before` now dispatches after `resux.config.*` and its modules are loaded, so a `build:before` handler a module registers actually runs. Registered before that point it never fired. The move has a cost worth knowing: by the time the hook fires the output directory has already been cleaned and the config module compiled to `<outDir>/server/config.mjs`, so a module that inspects an empty output directory sees a different world than the reference implies. A module that refuses a build still works. (#730)
- islands: an island build resolves `vue` to Vue's runtime-only build instead of the full build, which is 52,400 B gzip less on every island page and about 220 ms off the resume median on a throttled profile. What a project could lose: a component that compiles its own template string at runtime. The documentation never offered that shape, and it now warns at build time naming the component instead of failing at runtime with nothing said. (#739)
- runtime: the size budget now measures the minified artifact instead of the unminified source. That is a change of ruler, not a change of size: nothing about the runtime got smaller, and the figures below are not comparable with any budget number recorded before this release. The build used to budget the client runtime source string, which nobody downloads: on main at 0e70fb4 it read 433,895 bytes raw and 101,537 gzipped, while the same code through the build's own minifier reads 189,277 raw and 60,414 gzipped. The resume bootstrap reads 15,371 raw and 5,576 gzipped as source against 10,306 and 4,671 minified, its JSON data block included in both. The source figure was already past the real 100,000 gzip cap, which is why that cap was raised to 102,000 on 2026-12-11 and the bootstrap to 15,500 raw / 5,650 gzip: on that ruler the next honest change fails whatever it costs, and removing a comment still measured over. No cap is raised here; three are lowered, back to their real values: 100,000 gzip for the client runtime, 14,720 raw and 5,280 gzip for the bootstrap. The source figures are still printed by `npm run report:runtime`, and are not budgeted.
- publish: the installability check after a publish now waits up to twenty minutes per package instead of ten, and the job's budget is fifty minutes. On 1.12.0 the framework tarball answered 404 for all twenty attempts of the old budget while the registry already carried the version, so a publish that had succeeded went red and the second package was skipped. (#732)

### Fixed

- ui: a consumer's class no longer renders twice on `RxPopover`, `RxTooltip` and `RxDropdown`. The three folded `attrs.class` into their own class string and then merged it again. (#731)
- media: the documented top-level `image` block in `resux.config.ts` now reaches the client. The key was not recognised, so the build warned and every image shipped untransformed. When both placements are set the merge is one level deep: a key set in `runtimeConfig.public.image` replaces the top-level value for that key, a key set only at the top level still applies, a nested object set in both is replaced wholesale by the public one, and there is no way to unset a top-level key from `public.image`. (#735)
- icons: `public.icons.defaultSize` is read on the template path, and only when the project set it. An unconfigured icon keeps the size it had: the documented 1em and the code's 1.25rem are unchanged by this release. (#736)
- ui: `RxMotion` and `RxReveal` read `public.ui.animations.defaultPreset`. The preset resolved to `fade-up` and the module option was read by nothing. (#735)
- fonts: a family with one `src` and several weights now builds one face per weight instead of one face at the family's own weight, so a 700 heading stops getting synthetic bold. An explicit `faces` list is unchanged. (#735)
- head: a `noscript` entry takes `textContent`, `innerHTML` or `children` for its content, as a `script` entry does. `children` was silently dropped, so the one entry type that exists to hold content rendered empty. (#735)
- compiler: a static island `trigger` attribute that is not one of the six accepted values now warns at build time with the value, and a bound `:trigger` that resolves to an unrecognised value warns once per value per page at runtime. Both used to fall back to `immediate` with nothing said. (#735)
- compiler: a component inside an island that needs Vue's template compiler now warns at build time. The island build no longer ships the compiler, and the warning says the component renders nothing rather than that it may fail. (#739)
- cli: a Nitro build that ends on a signal now names the signal, and one that ends on an exit code names the code and where its output is. (#738)

## [1.12.0] - 2026-12-13

### Changed

- server: pages and API responses now carry `cache-control: no-store` by default. The generated `nitro.config.ts` already declared `/**` and `/api/**` as no-store, but `resux start` sent no `cache-control` at all, so a per-user page or a session-bearing `/api` response could be cached by a CDN or proxy in front of the app. Public files and `/__resux` assets keep their own `cache-control`, and a route rule the app declares still wins. If you rely on a CDN caching your pages, give those routes a route rule that caches them. (#635)
- server: a server error (5xx) no longer shows the message it was thrown with, on the error page or in the plain-text fallback. The visitor sees the reason phrase ("Internal Server Error"). Set `RESUX_DEBUG_ERRORS=1` to keep the message in a production response; development always shows it. A 4xx message a page wrote on purpose still reaches the visitor, and a request that asks for JSON gets a JSON error body instead of the HTML page. (#636)
- server: a request path the server cannot read now answers `400 Bad Request` instead of reaching the app. That covers percent-encoding that is not valid UTF-8 (`/tasks/%ff`, which used to be a 500 with a stack in the log) and an encoded control character (`/tasks/%00`, `%0a`), which used to arrive on a page as a route param. Readable paths, including `%2F` and UTF-8 text, are unchanged. (#662)
- server: a page route answers a write (`POST`, `PUT`, `PATCH`, `DELETE`) with `405` and an `Allow` header instead of `200` with the page HTML. `GET`, `HEAD` and `OPTIONS` still render, and a `POST` handler that exists is still handled first. (#654)
- server: an unknown path under `/api` answers a JSON 404 (`{ "statusCode": 404, "statusMessage": "Not Found", "message": "Page not found" }`) instead of the site's HTML error page, so a `$fetch` to a mistyped endpoint reports not-found and not a parse failure. A path under `/api` answers JSON whether or not a handler exists there, and elsewhere the request's own `Accept` header decides: a caller that asks for JSON gets JSON, and a browser asking for a page still gets the HTML error page. (#647)
- server: a route middleware that refuses navigation (`return false`) now renders the app's error page with its layout, the same as a 404 or a 500, instead of an 18-byte plain-text "Navigation aborted". The status is still 403. (#657)
- render: `:key` is no longer written into the HTML as `key="1"`. Vue never renders `key`; Resux did. The key is kept for client matching and transition groups and now appears as `data-key`. A stylesheet or test that selects on `[key]` has to select on `[data-key]`. (#645)
- server: `--no-security-headers` now also removes `x-content-type-options: nosniff` from files served out of `public/` and `assets/`. Before, pages lost the default security headers and static files kept `nosniff`. The flag covers the headers `resux start` sends; an app that enables the `resux:security` module, as the default template does, gets those headers from a build-time route rule and sends them whatever the flag says. Without the flag nothing changes. (#669)
- types: `ResuxHalalPolicy` no longer declares `stricterRules`, `additionalBlockedCategories` or `internalTeamNotes`. 1.11.0 already refused a policy that set one, and the type went on declaring them, so a TypeScript project could set a field the scan reads nowhere and get no complaint from its own editor. A JavaScript or JSON config that sets one is still refused at load, and `halalAI.categories` is the field that changes what the scan does. The removal lands in 1.12.0: taking fields out of a public TypeScript interface breaks anyone importing the type, and a breaking change below 2.0 goes in the minor. (#641)
- packages: a package listed in `packages.clientOnly` is no longer evaluated on the server when a page, layout, app or error component imports it statically, and for those components it is no longer bundled into the server output. The import is stubbed in the server module, so it yields no value on the server; the browser module keeps the real import. The build now warns once per file that does this and names `useClientPackage` as the supported way to read the package. A package that touched `window` at load used to fail the page with a 500. A static import of the same package in a server route, a server middleware or a plugin is not covered by this and still reaches the server bundle. (#658)
- halal: `halalAI.runtimeScan: false` now stops the build with an error instead of being accepted. The key was documented as the switch that turns the request-time scan off, and it could not do what it promised: it was read where the policy loaded, so it turned the scan off in a project directory and never took effect in a deployment, where the policy came from the working directory rather than the build output. The runtime scan is the only layer that reads content that exists only while the server runs - a database row, an API payload, a value echoed from a query string - and nothing else inspects it on its way to the browser, so a policy that sets the key is refused when it loads, with the field named. Remove the key. A route that serves bodies larger than the scan's limit raises `halalAI.runtimeScanMaxCharacters`, which makes the scan read more of a body, not less. (#642)

### Fixed

- dev: the dev watcher no longer watches `node_modules` and the other dependency trees, and a watcher that fails (for example `ENOSPC`, no inotify watches left) is reported once and the dev server keeps running. On a project with about 8,400 files under `node_modules` the dev process held 10,438 inotify watches; it now holds 51. (#637)
- icons: a unitless `size` (`size="24"`) becomes pixels, as the docs promise. It used to be written as `font-size: 24`, which a browser ignores, so the icon rendered at its inherited size. `2rem`, `1.5em`, `24px` and `var()` are left alone. (#643)
- icons: the `component` option of the icons module is honoured. `<RxIcon>` used to fail with "Unknown component" (a 500) while `<Icon>` worked. (#711)
- icons: an `aliases` entry now resolves for a configured collection. `aliases: { home: 'lucide:check' }` with `<Icon name="home" />` used to fail the build with a message that blamed the collection; the build now fetches the name the alias points at, and a failure names the alias and its target. (#659)
- icons: a build no longer prints "No Node icon sources are registered" next to "resolved N icon(s)". The loaders for custom SVG collections and installed `@iconify-json` packages were never registered in the published build, because the import that registered them was dropped by the bundler. (#664)
- i18n: `t("greeting", { name })` with a ref `name` renders the value, not `[object Object]`. (#648)
- messages: three error messages that sent the reader to `https://resux.dev`, which has no DNS record, now point at the published docs. (#646)
- template: the starter stylesheets set `overflow-wrap: anywhere` on the body, so an unbroken word or URL in a heading no longer makes the page scroll sideways on a 375px screen. (#651)
- create: the `nitro.config.ts` a new project ships is exactly what `resux prepare` would write, so `prepare` has nothing left to insert. (#656)
- client: navigating from a page that opted into `resumeAtLoad` to a page that did not no longer leaves `data-rx-resume-at-load` on the page element. (#668)
- deploy: with `buildDir` set, the deploy step reads the build output from that directory instead of `.resux` and no longer fails a successful build with "missing .resux/client output". When output is missing, the message names the directory it searched. (#670)
- server: a route middleware that redirects to the same request URL now answers `508` with a message and a console warning instead of redirecting forever. The comparison covers origin, path and query, so a redirect that changes the query still goes through, and an `/api` route answers the same status as JSON. (#693)
- server: the server finds its app root from the framework module instead of the working directory, so a start from another directory (`node .output/server/index.mjs`, a supervisor's cwd, or `/`) boots the build it belongs to. Before, such a start refused a report that was present, and a project that builds into its own directory had its output looked for in `.resux`. (#677)
- cli: `resux halal --help` now lists the halal commands (`check`, `report`, `explain`, `submit-review`, `verify-review`), and `resux halal` appears in the main help. Before, the flag fell through to the generic help, which named no halal command. (#639)
- client: work that finishes after the page has navigated no longer writes its result into the page that arrived. A handler that awaits `router.push` (or clears a cart before navigating), a scope refresh whose import or script awaits, and a pending async-data load all drop their patches when the payload or the scope record changed while they waited. Block ids are unique only inside their scope, so those patches used to overwrite the new page's blocks, and a page could mount with an empty block and nothing in the console. (#652, #709)
- halal: the source scan no longer reads the framework's own generated files as project text. The client runtime under `public/__resux/` is left out, and a project that builds into its own directory (`buildDir: ".build-out"`) tells the scan where it writes. Before, a build that wrote its output into a directory the scan reads reported the framework's joined arrays as a review requirement the developer could not answer, and build and dev then refused each other. A generated name is also blanked only when it looks generated, so `m68.casino99.mjs` is scanned rather than treated as a hash. (#681, #683, #682)
- halal: the runtime scan counts the response body against its size limit and keys its cache on the route and the policy as well as the body. A 200-character limit used to refuse a 21-character body, because the serialization's fixed overhead (kind, route, id, title, about 180 characters) was charged to the limit, and the refusal named that body. A body judged clean on one route used to answer an allowed verdict on another route whose path the rules match, such as `/casino-deals`, because the route was never read again. A refusal read back from the cache now carries the same reason as the first one. (#697, #698, #676)
- halal: the build writes its compiled policy into the build output it produced, and the server reads that copy before the config Nitro bundled, so a setting such as `halalAI.runtimeScanMaxCharacters` now applies in a server started from `.output` instead of running on the defaults. A build of an app with no `resux.config.ts` no longer fails: an output with no compiled config beside it is no longer treated as unreadable, so the project's own config, when it has one, is still the policy, and a project without one runs on the defaults, while a config file that is present and unreadable still refuses. A `halalAI` or `projectType` key in `resux.config.ts` now warns that the policy is read from `resux.halal.config.ts` instead of calling the key unknown. (#692, #680)

### Added

- build: `resux dev` logs one warning when route middlewares redirect to each other in a loop (`/a -> /b -> /a`), naming the chain and marking it a development check. The check follows the redirect, which runs the target page's middleware once for it, so production leaves it out: there the server answers the plain 302 with nothing in the log, and a page's middleware still runs exactly once per navigation. The redirect itself is unchanged, and the browser still stops with its own too-many-redirects page. (#660)
- build: `resux prepare` warns when a hand-written `prerender.routes` entry matches no page, which is what `"/"` and `"/about"` do under an i18n `prefix` strategy where the pages are `/en` and `/en/about`. The check runs on the static deploy path, so it fires when `deploy.target` is `static` and not on a Node build. The list is not rewritten. (#667)
- ui: a control's own event handler now runs before a listener passed on the tag, so `@change` on `RxSelect` receives the value the user chose rather than the previous one; the same ordering is fixed in `RxInput`, `RxTextarea`, `RxSwitch` and `RxDatePicker`. Attributes and listeners passed to a component now reach its root element - `inheritAttrs` is off and every component spreads a merged attribute object itself - so a consumer's `id`, `aria-label`, `data-*` and listeners are no longer dropped on `RxTooltip`, `RxDropdown`, `RxPopover` and `RxModal`. A click inside `RxModal` no longer closes it when the consumer passes a click listener, while a click on the backdrop still does. (#722, #727, #728)

## [1.11.1] - 2026-12-12

### Fixed

- publish: the publish job now checks out the release tag before it verifies anything. Before, it ran `node scripts/verify-published-package.mjs` in a workspace that held only the downloaded tarballs, so the installability check could not run at all: the 1.11.0 run failed sixteen seconds in with `Cannot find module`, after the framework package had published and before the create package did, so `create-resuxjs@1.11.0` never shipped. 1.11.1 is the same framework code with a working gate, and the verifier now says whether the registry has the publish and has not finished serving the tarball, or never received it.

## [1.11.0] - 2026-12-12

### Added

- assets: a public file now answers a single byte `Range` with `206` and `Content-Range`, which is what makes seeking in a video work; before, the whole file was sent and a media element could not seek in anything a Resux app served. A request for several ranges, a malformed range, an unknown unit or a reversed range still gets the whole file, because a partial answer that is not exactly what was asked for is a corrupt file rather than a slow one. A range the file cannot satisfy gets `416` with `bytes */size`. A ranged response is always the identity bytes of the file, never a slice of the gzip copy the build produced.

### Changed

- halal: a policy that sets `stricterRules`, `additionalBlockedCategories` or `internalTeamNotes` now fails the build instead of building green. All three are declared in `ResuxHalalPolicy` and read by no rule, so a project that set one believed it had tightened the scan when nothing about the scan had changed; the build now stops with `Unsupported configuration field "<field>". It is declared in the policy type but no rule reads it, so setting it would not change the scan.` Per-category actions belong in `halalAI.categories`, which the scan does read - `categories: { gambling: "allow" }` and so on. `stricterRules` and `internalTeamNotes` have no replacement, so the field has to come out; `stricterRules` names two switches (`blockAiChatWithoutModeration`, `blockUnmoderatedUserUploads`) that were never wired to anything either.
- icons: a collection named in `icons.collections` now resolves its icons at build time, and a configured collection that cannot resolve one fails the build. Before, the build resolved icons synchronously from a small built-in set plus whatever `@iconify-json` package happened to be installed, so `collections: ["mdi", "streamline"]` promised nothing: an `<Icon name="mdi:home">` in a project with no `@iconify-json/mdi` installed built green and rendered the placeholder glyph, with one console warning per name to show for it. Now, before any template compiles, the build collects the statically named icons in the project's templates and fetches the ones in a collection the config names that nothing local can answer, so those render. That is the first half. The second: when such an icon still cannot be resolved - the name does not exist in the collection, or the build has no access to the icon API - the build fails, naming the collection and the `@iconify-json` package that would have resolved it offline. A configured collection that silently renders placeholders is the thing this release stops. Two limits worth knowing: the failure is scoped to collections the config names, so an icon from a collection nobody configured keeps the old behaviour (a placeholder and a warning, build green), and a name that arrives through a binding (`:name="icon"`) is not knowable at build time and is still resolved at runtime as before. A project that configures a collection and builds offline now needs that collection's package installed.

- fonts: an italic or oblique face is no longer preloaded by default, including in a family whose strategy is `preload`. The browser only fetches an italic face when italic text renders, so preloading it put a file most pages never use on the critical path. If a page does show italic text above the fold, ask for the preload back on the face (`faces: [{ src: "...-italic.woff2", style: "italic", preload: true }]`) or on the family (`preload: true`). The `@font-face` rule is unchanged, so italic text still renders from the local file either way. This is a change to the head a self-hosted italic face produces, not a bug fix: check your own font config before upgrading if you rely on the old default.
- runtime: a link click with a click handler no longer reloads the page. Before, the browser had already started the navigation when the handler ran, so a same-page `<a>` under a `@click` did a full document load and the handler either ran too late to matter or did not finish at all. Two things are fixed: the inline resume bootstrap now cancels the click synchronously during dispatch, before any `await`, for a link with a handler, for a link nested inside a clickable ancestor, and when the handler calls `event.preventDefault()` itself; and the runtime then decides the navigation and performs it programmatically after it has awaited. Two consequences for a consumer: the bootstrap text changed, so a Content-Security-Policy that pins its hash must recompute that hash, and a click that used to end in a full page load now stays in the running page. Recompute it from the installed version, not from a copied value: with a stale hash the browser blocks the inline bootstrap, the page still renders its server HTML but never resumes, and nothing on it is interactive, with no build error before this release and only a console violation to show for it. What that costs, and the four hashes to use, are in `docs/guide/security-caching.md` under [What a stale hash costs](https://resux-docs.vercel.app/guide/security-caching#what-a-stale-hash-costs).
- security: a project that pins a `script-src` or `style-src` hash for Resux's inline output now fails its build when the pinned hash is not one the build emits, and the error names the hash to use. A stale pinned hash used to build fine and then break the page in the browser: the inline resume bootstrap or the built-in `<style>` element was blocked, so the page never resumed and nothing on the page or in the build said why. The hash goes stale whenever the bootstrap or style text changes, which a framework upgrade does. The check reads the policy from `resux:security` and from a `<meta http-equiv="content-security-policy">` in `app.head`, and it leaves a policy alone when it pins no hash or allows `'unsafe-inline'` or a nonce. That covers only a policy the build can see: a project that sets its Content-Security-Policy at a CDN or in a server header is outside the check, and for those [What a stale hash costs](https://resux-docs.vercel.app/guide/security-caching#what-a-stale-hash-costs) is the only thing between them and a page that renders and never becomes interactive.
- fonts: a family that names no `weights` now asks Google for its variable weight range instead of for nothing, so the weights the page uses render as themselves rather than snapping to the nearest loaded face. A family that names weights is unchanged. The request is resolved once per family per build, and a build that cannot reach Google warns rather than silently changing what it asked for. That probe is what needs the network: a build now needs outbound access to fonts.googleapis.com on this path, and each family that names no weights can cost up to four seconds when Google cannot be reached.

### Fixed

- compiler: `v-model` bound to a ref a composable returned now writes through `.value` and renders the value the ref holds. The compiler classifies a setup local by its initializer name, so `const title = useTitle()` was not a known ref: the handler emitted `title = $event.target.value`, an assignment to the const binding, so the model never changed and typing in the field did nothing; the input also rendered the ref object as its value, because the model's read side was not unwrapped either. Both sides now treat a bare local the compiler cannot classify the way an interpolation already does: the read goes through `unref`, and the write goes through `.value` when `isRef` says the local is a ref. A local the compiler can see is a plain value keeps the plain assignment, and a `let` local keeps the branch it had, so the only binding that changes is one that was silently doing nothing.
- runtime: a binding inside a raw-text element that the client renders itself - a `textarea`, `title` or `option` created by a `v-if` or a `v-for` - no longer shows the resume marker as text. The client built a `<span data-rx-text="...">` for the interpolation, and inside a raw-text element that markup is not an element at all: the parser reads it as text, so the page showed `<span data-rx-text="s2:b0">hello</span>` where the value belonged. 1.8.0 shipped this; 1.8.1 stopped it as a side effect of the raw-text fold and nothing guarded it. A browser test now fails if the fold is removed.
- media: a `ResuxPicture` with priority now preloads the first source in document order instead of the `<img>` fallback, including a hand-written `<source>` child, which renders ahead of the generated ones. The fallback is never used while the browser supports a source, so preloading it bought nothing and the browser downloaded both files. The `<link rel="preload">` a page emits changes with it: its `href`, `type` and `imagesrcset` now describe that first source instead of the fallback image. The choice is static, so a source with `media` conditions is not matched at build time and the preload can name a file some visitors will not use. A picture with no `<source>` is unchanged and still preloads its fallback.
- halal: a review approval on a finding can now be honoured from the CLI, which it never could before. `resux halal check` and `resux halal verify-review` called `verifyReviewApproval` with two arguments while the verifier requires the project name and the evidence hash, so both commands refused every `review_required` project with "requires the current project name" whatever approval was on disk. They now pass the same two values the build guard passes, so an approval the build honours is honoured here too, and an approval signed for a different project or for content that changed after the review is still refused.

## [1.10.3] - 2026-12-11

### Fixed

- halal: a file or folder the content scan cannot read now fails the build naming the path, instead of being dropped from the scan so the project passed with that content unscanned. That covers an unreadable folder, which matters most because every file inside it would go unscanned, an unreadable entry, an unreadable file, and a first-bytes read that could not be made, which used to be read as "this file is binary, leave it out".
- halal: a scan directory or a project root that is not there now fails the scan naming it, instead of returning no files and a clean verdict for a project that was never read. A project that has not been built is still not a failure: the built-output pass checks for `.output` itself and reports nothing to scan.
- halal: a project `package.json` the scanner cannot use fails the scan naming the file: unreadable, not valid JSON, or not a JSON object. Before, the project was scanned as one with no dependencies, so its dependency rules had nothing to judge.
- halal: a file the analyzers can read but cannot analyze is now a review finding naming the file, instead of disappearing. The constant folder and the dynamic-construct check each swallowed a parser failure, so a construct or an assembled string in that file went unseen. A caller that records no findings still gets the throw, so the failure is never silent.
- halal: the built-output pass reports analyzer failures too. It runs with the construct check off and used to discard the analyzer's failures, so a built file that could not be analyzed passed silently. Those findings now travel in their own `analyzerFindings` field, kept apart from the split between project text and dependency text, and they reach the verdict.
- halal: a built-output file whose text cannot be prepared for the scan now fails with the file named, instead of surfacing as a bare stack overflow with no path.
- halal: an installed dependency whose own `package.json` cannot be read is a review finding naming `node_modules/{name}/package.json`, instead of that package being judged by its name alone. A dependency that is not installed is still skipped.

### Tests

- halal: the unreadable file, folder and entry cases, a first-bytes failure, and a missing scan directory and project root. The permission cases run on POSIX only, because Windows does not deny a read on `chmod 000`; the entry-disappears case runs everywhere.
- halal: an analyzer failure in the constant folder and in the dynamic-construct check, and the same failure reaching the built-output verdict through the separate sink.
- halal: a built-output text filter that fails, a project manifest that is unreadable, invalid or not an object, and a dependency manifest that cannot be read, with a control proving a dependency that is not installed is still skipped.

## [1.10.2] - 2026-12-10

### Fixed

- halal: a deployment now reads its policy from the compiled config its own build shipped, found from the framework module's own location. Before, a deployed site has no `resux.config`, so the request-body guard and the response scanner fell back to the framework defaults instead of the policy the project declared: a category the project had hardened to a hard block was scanned at the default review level. A `resux.halal.config` file or a `resux.config` in the working directory can no longer change the policy a deployed site enforces, and a dedicated halal file is folded into the compiled config at build time, including for a project with no main config.
- halal: a build output whose compiled config is missing or unreadable refuses with `halal_config_error` naming the path, instead of falling back to the defaults. The guard checks the copy the deployment actually reads, so a `minify: true` build in the project's own `nitro.config.ts`, which drops the raw config chunk from the deployment, now fails the build and names the missing file rather than shipping a site that refuses every request.
- halal: a runtime policy that cannot load now returns the framework's 451 refusal with reason `halal_config_error`, instead of throwing a configuration error into every page render and server-handler response, which surfaced as a 500.
- halal: a project whose config cannot be loaded is no longer scanned on the defaults. The loader caught every failure and returned an empty config, so a project that had hardened a category to a hard block was blocked with its config loaded and passed with it unloadable. It now throws and the guards refuse. A project with no config file at all still gets the defaults.
- compiler: a member read on a ref returned by a composable, as in `{{ user.name }}` where `user` comes from a composable, now reads through the ref instead of off the ref object.
- compiler: a text interpolation that is one bare name off a setup local the compiler cannot classify now goes through `unref`, so `{{ title }}` on a composable-returned ref prints the value instead of `[object Object]`. Plain objects, inline factory locals, template locals, props and imports keep their plain read.
- runtime: the `sizes` attribute is parsed with a linear scan instead of a pattern that backtracked on the input the browser hands over. Both runtimes carry the change.
- snapshot: the ownership check reads the page's tags by scanning them instead of guessing at their shape, so markup in the document can no longer silence it. The page payload is read from the last script that carries its id.
- cli: `resux start` no longer rewrites the halal guard on every start when the guard already matches.
- quality: all thirteen sorts Sonar flagged now state their comparator.
- compiler: a directive value that is a bare template name now reads through the ref it resolves to. Before, `v-if="open"` or `v-show="open"` on a ref returned by a composable read the ref object rather than its value, and a `v-for` alias named `unref` collided with the helper the compiler injects into every component's expression closure, so the key and the text rendered the helper's own source. The compiler now excludes its injected `unref` only when the template did not declare that name, so a v-for alias called `unref` keeps its own binding.

### Changed

- docker: the container runs as the `node` user, and the generated Dockerfile ships in the template. The secret mount stays optional, the app root is owned by that user, and both secret cases are documented.

### Performance

- core: the trailing-slash trim is a backward scan instead of a pattern that was quadratic in the length of the run. The client router runs it on `location.pathname`, which the browser hands over raw. The same helper replaces the separator and dot trims, in all three client copies and on the server.
- runtime: the style attribute's trailing semicolons are trimmed with a backward scan in both the server render and the client copy. One call with a run followed by a failing character cost 1.07 ms at 1 000 semicolons and 69.62 ms at 8 000.
- runtime: the whitespace tail is trimmed with a scan in both runtimes.
- media: the lazy media chunk trims its style semicolons with a scan. The audit measured 5.14 ms to 81.66 ms going from 4 000 to 16 000 semicolons.
- ci: the runtime-regex check now loads every source the browser is served, not only `getClientRuntimeSource()`, so 82 911 bytes of shipped client code that went unanalysed is covered, and the baseline is keyed by source label so an entry for one chunk cannot silence a finding in another. The build fails on a super-linear pattern in any of them.

### Tests

- halal: the shipped-config resolution, the deployed-copy guard, the refusal for a missing or unreadable config, the minified-chunk parser, and a real `minify: true` build that must fail naming the deployment copy.
- halal: the runtime policy cache reset is pinned in both scanners.
- compiler: the composable-ref member read and the bare interpolation, each with the mutation it catches.
- resume: the at-load negative case blocks `DOMContentLoaded` at capture, the refresh guard is pinned above the 1488 write, and a server child whose props differ only in key order is adopted.
- islands: the attribute boundary at an island, and a snapshot inside one.
- browser: the component browser checks moved out of `/tmp` and into the repo.
- compiler: the template-reference harness now supplies the `unref` the compiler writes into an expression through the scope map it already builds, so a directive fixture evaluates the same way the setup destructure does. The harness still evaluates compiled expressions with `new Function`, as it always has.
- runtime: the growth assertions judge growth on a step with a bound in the gap instead of a cold millisecond, and the sizes parser is covered against a frozen table at other densities and a width.

### Notes

- A deployed site that was built before this release still carries its policy only if the build shipped it. Rebuild with 1.10.2 and check the build output for the compiled config; a build that cannot ship the policy now fails instead of deploying a site that scans on defaults.

## [1.10.1] - 2026-12-09

### Fixed

- runtime: a declared snapshot on a target the runtime patches through a text binding now keeps the marked node in the document. The program wrote the value with `textContent` on the declared target, which removed the marked node inside it, and since `applyPatches` re-queries the DOM for a text patch, every later patch stopped matching: the store's cart badge showed the stored count at first paint and then stayed there while storage moved from 1 to 2 to 3. The value is now written into the marked node itself, whichever marker names it, so the node the runtime patches stays on screen. That write is what this release proves, at first paint and through later updates.
- runtime: a target that wraps a raw-text host is fixed by the same change. The program looks for `[data-rx-text],[data-rx-text-host]` and reads the marker from either, so a target wrapping a `<textarea data-rx-text-host>` no longer loses the host and its marker when the stored value is written.

### Changed

- runtime: the warning for a declared target the runtime also owns now fires only where the declaration still loses its value: a target inside a server-rendered island container, a selector that cannot be checked, a text-binding target with more than one binding, and a text-bound target whose declared path a non-empty resumed state does not carry. A text-bound target whose path the state carries is seeded and is no longer reported. A binding node that holds markup is still reported, but the message now says what is lost: the markup inside the binding, not the update, because the runtime re-queries the node. The check is given the payload the document assembly holds, because the payload element is written into the body after the check runs, and an empty scope state is treated as nothing to judge rather than a missing path.

### Notes

- runtime: what the snapshot program seeds is the state the page resumes with, at the declared path, and only where that state already carries the path. Where the value is the page's own scope state, the payload carries it (`{"count":1}`), the seed writes the stored value into it, and the boot resumes from the stored value: measured in Chrome on a page using `useState('count')` with 5 stored, the badge reads 5 at first paint, the payload state is 5, and one click reads 6. Where the value is a plain ref the component owns, the ref is not serialized, so the scope state is empty, the seed has nothing to write, and the runtime's own 1 patches over the stored 5 at the next update: the badge reads 5 at first paint and 2 after a click. The program only seeds a node the runtime patches, which it finds by the `data-rx-text` or `data-rx-text-host` marker; on a plain static node there is no marker, so the stored value is written and stays, which is the case the feature opens with. An app that seeds its own state, as the store does by hydrating its cart, keeps the stored value. Whether a plain ref should be seeded too is a separate decision, not part of this release; nothing warns about that shape today, because the ownership check treats an empty state as nothing to judge.
- runtime: two known limits, both documented rather than fixed: two declarations naming the same path with different storage keys collide and the last seed wins, and a binding whose expression is not the declared path is reverted by the next patch with nothing able to detect it.
- runtime: the snapshot program grows to 1,553 bytes raw and 789 gzipped (was 699 / 433 in 1.10.0), and a page with one declaration costs 1,690 raw / 867 gzipped in total (was 836 / 510; two declarations 1,732 / 882). Only a page that declares a snapshot pays it. The program text is still identical on every page, so one CSP hash still covers it: `getSnapshotCspHash()`.

## [1.10.0] - 2026-12-09

### Fixed

- runtime: a `false` value on a bound attribute is written as the string `false` for every attribute except a real HTML boolean attribute, on the server render, in the patch stream and in markup the client inserts. Before this, the server wrote `data-open="false"` and the client removed `data-open` at the first patch, so a closed element that rendered with the attribute lost it, and `aria-expanded="false"` lost its value entirely, which changes what a screen reader announces. The boolean list is one set, used by all three paths, and it now covers `download`, `capture`, `disablepictureinpicture`, `disableremoteplayback`, `webkitdirectory` and the three `shadowroot*` attributes. Two rules moved with it: only `null` and `undefined` remove an attribute, so `:alt="''"` writes `alt=""` instead of dropping it, and a value that is not a real boolean attribute is never dropped for being false.
- halal: a build that requires an authenticated report records that requirement inside the signed report, and `resux start`, `resux preview`, the production server guard and the build's own post-build check enforce it from the artifact. Before this the requirement lived only in the build's environment, so an artifact built with it could still be served by a process with no signing secret that set `RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT=true`. Reports now declare their format: format 2 records the requirement either way, so a file at that format with no requirement field is refused as edited, a format value this framework does not write is refused rather than read as format 1, and the flag cannot excuse either, while a report with no format is format 1, written before either field existed, and keeps the behaviour it had. What this does not close: when no secret is present nothing in the process can verify the file, so an artifact whose own contents were rewritten is indistinguishable from a build that never required authentication. Two rewrites reach that state. The cheaper one is to delete both the format and the requirement field, which leaves a file that reads as format 1, written before either field existed, and keeps the behaviour format 1 had; the other is to keep the format and set the requirement to false, which format 2 accepts from a file it cannot verify. Both need a start process that has no signing secret and sets the flag, and neither is closed by anything in this process: a production build now always carries a secret, because a build with a deploy target set fails without one, and a production start must have the same secret for the guarantee to hold.
- runtime: `useFetch` during SSR sends the visitor's `cookie` header to a same-origin `/api` route, so a page that reads the session while it renders paints the visitor's own data instead of the anonymous state. The header is added only when the call is the same origin as the page being rendered: a relative `/api` path, or an absolute URL whose origin is this request's origin, which is what a page that composes its API base from the request host produces. A caller's own `cookie` header wins, and a call to another origin still gets nothing. Authorization headers are not forwarded.
- halal: the build and start warnings no longer say a modified Halal report is rejected when the report carries an unkeyed `sha256` checksum. Anyone who can write to the artifact can recompute that checksum, so it catches an accidental edit and nothing else. The warning now says what the checksum does, and names `RESUX_HALAL_REPORT_SIGNING_SECRET` as what rejects a modified report.

### Changed

- halal: a build that runs in a real deployment environment now fails when `RESUX_HALAL_REPORT_SIGNING_SECRET` is not set, instead of writing a report signed with an unkeyed `sha256` checksum and warning. Anyone who can write to the deployed output can edit that report and recompute the checksum, so a report served in production has to be signed with a secret. A deployment environment is a provider that set one of its own variables (`VERCEL`, `NETLIFY`, `CF_PAGES`, `CLOUDFLARE_PAGES`, `WORKERS_CI`, or the others the resolver already detects) or a project that set `deploy.target` in its config; a `NITRO_PRESET` naming a provider counts too. A committed `netlify.toml` or `wrangler.toml` on its own, and a `NITRO_PRESET` chosen for a local `node-server` or `static` build, stay local: those builds keep the warning and still build. `resux compile` answers the same question as `resux build`. **This makes an existing CI build that targets a provider fail until it sets the secret.**

### Added

- runtime: a page whose declared snapshot target is one the runtime also owns now reports it, once per route and target, naming the target and the case: the target is inside a server-rendered island container (or is the container), or it carries or contains a `data-rx-text` binding. Both cases end in the stored value being put back and flickering, and neither is fixable by re-applying the value after hydration. An error in development, a warning in a production build. A target selector the check cannot resolve as a simple `#id` is reported as unchecked. For an island target the report is the whole of what the declaration gets: it does not keep the value, because the island hydrates its own container from the props it resumed with, and nothing in the declaration changes that. A target beside an island is ordinary static markup: it is not reported, and it seeds as usual.
- runtime: a page can declare persisted display values it wants correct before first paint, in page meta: `definePageMeta({ snapshot: [{ key: "nun-cart", path: "count", target: "#cart-badge" }] })`. The build emits one JSON block of declarations plus one fixed program at the end of the body, where every declared element is already parsed. The program reads the storage key, walks the dot path, accepts only a string, number or boolean and writes it with `textContent`, then re-runs on a bfcache `pageshow`. Unreadable storage, a corrupt payload, a missing path, a value of the wrong shape or a missing element all leave the server-rendered value in place. It boots no component and attaches no handler, so this is for display only; a page that needs real resumption still sets `resumeAtLoad`. A page that declares nothing emits neither the block nor the program, and a build where neither the app nor any page declares anything pays zero bytes; an app-level declaration costs every page its block by design, which is the point of declaring a layout's badge once. An app can declare entries once in `resux.config` under `snapshot`, and they apply to every page, with a page entry winning over an app entry for the same target, so a badge that lives in a layout is declared once. Measured with `gzipSync` at level 9: the program is 699 bytes raw and 433 gzipped, and a one-entry page adds 836 raw / 510 gzipped in total (two entries 888 / 526). The program text is identical on every page, so one CSP hash covers it: `getSnapshotCspHash()`.
- runtime: a snapshot declaration is reported when the runtime also owns its target: a target inside a server-rendered island container, and a target that is or contains a `data-rx-text` binding node. The stored value would be written before first paint and then put back when the page resumes, which is a flicker and, in production, no console message at all. `findSnapshotTargetConflicts()` is exported for the same check, and a target whose selector it cannot resolve to an `#id` is reported as `unchecked` rather than passed over. The CSP hash of the program has its own entry, `resuxjs/runtime/snapshot-csp`. Also: `export default definePageMeta({...})` is a compile error now instead of compiling a page with no page meta.

## [1.9.0] - 2026-12-09

### Fixed

- runtime: `definePageMeta({ resumeAtLoad: true })` now works on a page whose client boot plan is not `interaction`. The inline resume bootstrap is only emitted in that mode, so an eager page (lazy media, a teleport, a media attribute) or a page whose only client work is its own scopes shipped the marker with nothing behind it and stayed unpatched until the visitor interacted. The runtime client now resumes a marked page itself as soon as it runs when the inline bootstrap is absent, and leaves the bootstrap alone when it is present, so exactly one path resumes. A marked page with no client code at all no longer carries the marker, and is reported: an error naming the route in development, a warning naming it in a production build. That report becomes a hard build failure in 1.9. The generated client runtime source grows 1,170 bytes raw and 436 bytes gzip -9 (97,166 from 96,730, measured with `gzipSync` at level 9 on the source the build writes), and only a page that loads the runtime client pays it: the inline bootstrap text and the HTML of an unmarked page are unchanged.

### Added

- runtime, compiler: a bundled server build renders Vue islands to HTML during the request from the same props the browser mounts them with, and the browser hydrates that markup instead of rebuilding it. On the island fixture this moves 12 of the 14 baseline island checks from FAIL to ok and leaves the "slot receives the children after hydration" check failing by design, because children stay fallback-only. An island marked `client-only`, an `interaction` island, a build with no server renderer, and an island whose render throws are all served exactly as before, byte for byte.
- compiler: the build warns when an island reads a browser global while it sets up, at the top level of its script or in a `computed` getter, naming the island, the file and the line.

### Note

- The island's markup is 4-10% of the page on the fixture (raw 5,254 -> 5,586 bytes on `/props`, 5,318 -> 5,695 on `/children`, 5,357 -> 6,022 on `/two`; gzip -9 2,029 -> 2,160, 2,060 -> 2,194, 2,029 -> 2,164). Pages without an island are byte-identical after hash normalisation.
- `vue/server-renderer` is already a dependency of `vue`, so server rendering adds nothing to install. An island page's client JavaScript grows by 129 bytes, 81 of them in the shared runtime chunk and 48 in the island's own entry chunk, which already bundled Vue, so nothing new is imported; a page with no island loads no client JavaScript at all and its served HTML is byte-identical.
- Children of a server-rendered island are fallback-only: they are kept beside the container in an inert `template` and never reach the island's slot. Real slot content is a separate decision and is not implemented.

## [1.8.8] - 2026-12-09

Patch release. A page can now opt into resuming its scopes at load, through a typed page-meta key, and a page that does not ask for it is unchanged.

### Added

- resume: `definePageMeta({ resumeAtLoad: true })` is a typed `PageMeta` key. The page root carries `data-rx-resume-at-load="true"` and the browser resumes every scope the page server-rendered once the document is parsed (`DOMContentLoaded`), instead of waiting for the visitor's first interaction. Off by default: a page without the flag emits no marker, and its inline bootstrap is the same text as 1.8.7 byte for byte (4,832 B, asserted against the text captured from the published package). A page that opts in serves 4,856 B, 24 bytes more. Two costs are stated in the type: images and web fonts can still be pending at `DOMContentLoaded`, so an `onMounted` that measures layout can read a pre-layout value where it used to run after `load`; and a page's scopes mount one after another rather than together, so a page with many scopes pays the cost serially.

### Note

- An app with a page that sets `resumeAtLoad` must add the two new hashes from `getResumeBootstrapCspHashes()` to its `script-src`; the helper now returns four. An app that never opts in only ever emits the two it already had, so its policy does not change.

## [1.8.7] - 2026-12-09

Patch release. Content-hashed island CSS under `/__resux/assets/` is now served immutable instead of `no-store`, so a repeat visit is served from the browser cache instead of refetching the stylesheet.

### Fixed

- cli: the preview and dev static server applied the immutable rule only to `/__resux/runtime/` and `/__resux/chunks/`, so hashed island CSS in `/__resux/assets/` was served `no-store` while the hashed JS chunks beside it were cached for a year. `/__resux/assets/` now takes the same `assetMaxAge` rule, in the generated nitro config, in `templates/default/nitro.config.ts`, and in the upgrade of an existing `nitro.config.ts`. Measured on a real server with headless Chrome, two rounds over two pages of an app with one scoped-CSS island: the stylesheet's response changes from `no-store` to `public, max-age=31536000, immutable`, and on the second navigation the browser serves it from its cache, so the transfer is zero. `main.css` and `lab.css` are not in that folder and stay `no-store`. (#463)
- compiler: an immutable header is only safe for a name the bundler hashed, so the client build now fails if any file under `client/assets` has no 8-character hash segment in its name, or is not one of the names the bundler emitted. A real build with `assetFileNames` mutated to drop the hash exits 1 and names the unhashed file. (#463)
- compiler: the same check no longer passes over a directory it cannot read. It used to catch every `readdir` error and treat the directory as empty, so an unreadable subtree under `client/assets` was skipped and the build asserted nothing about it. Only a directory that does not exist now means nothing to check, and any other error fails the build naming the directory. The 8-character pattern is not what certifies a name as a hash, since a plain name like `bg-gradient.css` matches it; what a fixed name cannot fake by itself is membership in the set of names the bundler emitted, and the check requires both; a plugin that emits a fixed name containing an 8-character segment satisfies both, which is the one shape it does not catch. (#466)

### Note

- An existing project picks up the new rule on its next `resux dev`, `build`, `preview`, `start` or `prepare`, each of which upgrades `nitro.config.ts`. Until then it keeps its current config and the old header. (#463)

## [1.8.6] - 2026-12-09

Patch release. An app that uses `resuxjs/ui` no longer gets a `[resux-safety]` warning about the design-token map that module publishes.

### Fixed

- compiler: the build-time scan of public `runtimeConfig` reports a key whose name contains `TOKEN`, and the ui module always publishes `public.ui.tokens` (an empty object when no tokens are set), so every app that imported `resuxjs/ui` warned and a build under `halalAI.strict` threw on its own token map. `ui.tokens` now skips the key-name check while it holds a plain object, meaning a prototype of `Object.prototype` or null. Its children are still scanned by key name and by value, the same name anywhere else is still reported, and a string, `Map`, `Set`, `Date` or class instance at that path is still reported. (#462)

## [1.8.5] - 2026-12-09

### Note

- The trade in one sentence: with no signing secret a report is now verifiable but forgeable, where 1.8.4 made it unforgeable but unverifiable and unstartable; the remedy is the secret, and every configuration with a secret is now stricter than 1.8.4 because a blocked verdict, an expired report, a checksum mismatch and a missing report are all fatal on both start paths, where the programmatic handler used to serve them with a warning.
- What the Halal report guard does at start is a contract, not an implementation detail. A blocked report and an expired report are refused, always. A report that does not match its checksum is refused, always: that is evidence it was modified after the build. A missing report is refused unless the artifact carries `halal-report.unscanned.json`, the record a build writes when it ran without the report pass (the compiler-API `buildProject` path); that record is honored only while `RESUX_HALAL_REPORT_SIGNING_SECRET` and `RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED` are both unset, so a process that authenticates reports refuses an artifact that was never scanned. An HMAC report this process has no secret for cannot be checked by anything here, so it is refused too, unless the operator sets `RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT=true` (the word, in any case) to serve it anyway, knowing nothing verifies it. The only thing that may make this guard tolerant is a named configuration decision by the operator, never a property of the artifact under inspection. `RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED` fails closed: only `false`, `0` or empty turns authentication off, so `1`, `TRUE`, `yes` and a typo all keep it on. A build without the secret signs the report with an unauthenticated checksum, which any later process can verify, instead of an ephemeral HMAC secret that nothing could verify.

## [1.8.4] - 2026-12-09

Patch release. In the browser build, `resuxjs/runtime` now resolves to the same shared client runtime as the bare `resuxjs` entry, and that runtime exports the reactivity, routing, config, error, device and i18n helpers a browser module imports.

### Fixed

- compiler: a browser module that imported a setup composable from `resuxjs/runtime` bundled a second copy of the server runtime into its page chunk, 3,810 bytes raw / 1,392 gzip larger than the same module importing the root entry, and then threw `useState() is only available while executing a Resux component setup` on the first click. Both specifiers now resolve to the content-hashed client runtime, and the two builds emit byte-identical page chunks. (#450)
- compiler: a browser module that imports a name the client runtime does not export now fails the build with the file and the name, instead of leaving the browser to throw `does not provide an export named` on load. (#450)
- runtime: the client runtime now also exports `useRoute`, `useRouter`, `useRuntimeConfig`, `useError`, `createError`, `showError`, `clearError`, `useDevice`, `navigateTo`, `useI18n`, `useLocalePath` and `useSwitchLocalePath`, so a browser module can import them from either specifier. In the browser they are setup-scoped: `useRoute()` outside a Resux component setup throws the same error `useState` throws, while the server's `useRoute()` works in server data. `navigateTo` keeps two meanings, because the compiler still rewrites a client middleware's `navigateTo` to `defineClientRouteRedirect`. `readBody`, `setHeader` and `abortNavigation` stay server-only and fail the build from either specifier. (#451)

### Note

- Both specifiers resolve to the shared client runtime in the browser build, so `resuxjs/runtime` no longer costs a page chunk the server runtime. `resuxjs/runtime` is still the import path for server modules, where it resolves to the full server runtime. (#450)
- The client runtime now exports `ref`, `computed`, `reactive`, `readonly`, `watch`, `watchEffect`, `nextTick`, `unref`, `toRef`, `toRefs`, `isRef` and `isReactive`, so a browser module can import them from either specifier. The implementations were already in the chunk; the export statement adds 95 bytes raw / 59 gzip to the shared client runtime. (#450)
- The routing, config, error, device and i18n exports add a further 499 bytes raw / 113 gzip. Both figures were measured on the shared `runtime-client-<hash>.mjs` chunk of the showcase app's client build, raw as emitted and gzip at level 9 (`node:zlib` `gzipSync(bytes, { level: 9 })`): 182,259 bytes raw / 57,096 gzip before #450, 182,354 / 57,155 after it, and 182,853 / 57,268 after #451. (#450, #451)

## [1.8.3] - 2026-12-09

Patch release. Resux's public `Ref` and `ComputedRef` types now carry Vue's own ref brand, so a project that type-checks its templates with `vue-tsc` reads a ref's value instead of the wrapper. No runtime change: the built JavaScript is byte-identical, and no bytes were added.

### Fixed

- types: `Ref<T>` is Vue's `Ref<T>` plus the `__v_isRef` flag Resux has always had, and `ComputedRef<T>` is a read-only `Ref<T>`. `vue-tsc` unwraps a template binding only when the binding's type is assignable to Vue's `Ref`, whose brand is a unique symbol that no value carries at runtime, and a look-alike type of our own was not assignable: every read of a ref's value in a template was reported as a missing member. On one real project this took a `vue-tsc` run from 213 errors to 7. (#448)

### Note

- `ComputedRef` is deliberately not Vue's `ComputedRef`. Vue's type also carries a `ReactiveEffect`, and this implementation has none, so claiming it would describe an object that does not exist. A Resux computed is a read-only ref, and the type now says exactly that. (#448)

## [1.8.2] - 2026-12-09

Patch release. The media player's stylesheet is no longer part of the style block every page carries, and a hash-only `style-src` policy needs one more hash.

### Changed

- runtime: the built-in `<style>` element no longer includes the media player's rules. A page that renders a `ResuxVideo` carries them in a second `<style data-rx-video-css="true">` element, and a client-side navigation to such a page gets them from the route payload, injected before the new content is swapped in. The built-in block drops from 9,269 to 2,766 bytes raw (2,322 to 1,021 gzip) on every page that renders no video; a page with a video carries the same total as before. (#445)

### Action required for a hash-only Content-Security-Policy

**If your policy is `style-src 'self' <the built-in hash>`, the player is now blocked until you add a second hash.** The page has a second style element and it needs its own source. Add `getVideoStyleCspHash()` from `resuxjs/runtime/resume-csp` beside `getBuiltinStyleCspHash()`:

```ts
import { getBuiltinStyleCspHash, getVideoStyleCspHash } from 'resuxjs/runtime/resume-csp'

const styleSrc = `style-src 'self' ${getBuiltinStyleCspHash()} ${getVideoStyleCspHash()}`
```

A nonce-based policy needs no change: the second style element carries the page nonce, and so does the copy the runtime injects after a client-side navigation. Nothing registers the second hash automatically, so a policy built by hand has to list it. See the Content-Security-Policy section of the security guide.

## [1.8.1] - 2026-12-09

Patch release. Scoped styles inside a Vue island are delivered again, on a full page load and on a client-side navigation.

### Fixed

- runtime: a text binding inside a `textarea`, `title`, `option` or `noscript` rendered a wrapper `<span data-rx-text="...">`, and those elements read that markup as their text, so a form submitted the span as its field value and a plain page showed `<span data-rx-text="s0:b0">hello</span>` as visible text. The binding now sits on the element itself, and a raw-text element's static text and bindings are folded into one interpolation. Both changes are load-bearing for different template shapes, a lone binding and a mix of static text with bindings. (#441, #442)
- compiler: an island's scoped styles were compiled and emitted as a real CSS asset but nothing linked it, so the island mounted with default computed styles and no CSS request was ever made. The build now records each island's stylesheets and the page head links the ones it renders. (#443)
- compiler: the recorded list was the island's own chunk only, so a component rendered inside two islands had its scoped CSS split into a shared chunk and recorded for neither of them. Each entry is now the island's full CSS closure, its own chunk's imported CSS plus that of every chunk it imports. (#443)
- runtime: a client-side navigation replaces only the body, so the head link could not carry the island's stylesheet and the island mounted unstyled. The page's island-to-stylesheet map now travels in the client payload and the island loader links any missing stylesheet in parallel with importing the island's module, then mounts. If a stylesheet does not settle, the loader stops waiting after 1.5 s and mounts the island anyway, so the worst case is an unstyled island rather than a missing one. (#443)

## [1.8.0] - 2026-12-09

Minor release. A page's server-side data can read the request headers, state written outside a handler patches itself on a task, and the loading indicator covers client data requests instead of only route transitions.

### Added

- runtime: `useRequestHeaders()` in page setup, so server-side data can read the incoming request's cookies and headers. It answers with an empty object on a client render, and nothing from the request is serialized into the page payload. (#436)
- runtime: the loading indicator now covers client data requests as well as route transitions. `runtimeConfig.public.router.loadingIndicator: false` turns it off, and a project that ships its own `[data-rx-loading-indicator]` element keeps it: the runtime adopts that element instead of drawing the built-in bar. (#438)

### Changed

- runtime: the default loading indicator creates no element and runs no interval. It is an attribute on the route container plus built-in CSS, with a 120ms start delay and a 300ms minimum visible time, so a navigation that finishes in under 120ms shows no bar at all. The built-in style block grows by 417 bytes gzip on every HTML response, inline and therefore not separately cacheable, and the generated client runtime grows by 3,877 characters for this work, 8,944 characters for the release as a whole (392.9 to 401.6 KiB raw, 89.2 to 91.8 KiB gzip, inside the 500 KB and 100 KB budgets). (#438)
- runtime: client data requests now emit `resux:route-transition` with `fetching` and `idle`. A listener that treated that event as navigation-only should check `state` before acting on it. (#438)

### Removed

- component: the `estimatedProgress` prop on `<ResuxLoadingIndicator>` is gone. It took a function, a function does not cross to the browser in the payload, and no client code read the `data-estimated-progress` attribute it emitted, so passing one never changed the bar. (#439)

### Fixed

- runtime: state written outside a handler, after the handler has settled, now schedules its own patch on a task instead of waiting for the next interaction. A write from a timer, a socket callback or a later macrotask reaches the DOM on the next task. (#437)

## [1.7.0] - 2026-12-08

Minor release. The first click a visitor makes now patches, a type used in a template expression no longer becomes a scope binding, `getQuery` reads the query string through the nitro path, and a parent re-render keeps its component children. It also carries self-hosted fonts, a load-strategy selector on `ResuxVideo`, `definePageMeta({ resumeAtLoad: true })`, and the compiler, runtime and CI fixes from the audit since 1.6.0.

### Added

- runtime: `useGlobalState`, `apiURL` and `$fetch` are exported from `resuxjs/runtime` and from the package root, so the imports in the reference docs resolve instead of failing the client build with `MISSING_EXPORT`. All three are runtime built-in globals that the compiler already auto-imports, so a project that exports its own `$fetch`, `apiURL` or `useGlobalState` now gets the build's collision warning: the built-in wins and the project's export has to be imported explicitly. (#371)

- fonts: scan declared families, self-host them with a cache, and require the licence text (#426)
- runtime: resume a page's scopes at load behind definePageMeta({ resumeAtLoad: true }) (#425)
- runtime: give ResuxVideo a load-strategy selector over the loading machinery it already has (#422)
- runtime: read the runtime config from the event in server handlers and server middleware (#420)
- compiler: warn when an enhancement file lacks the .client suffix (#406)
- compiler: auto-import composables, utils and shared at build time (#405)
- errors: let clearError take a redirect (#400)

### Fixed

- compiler: do not bind a type used in a template expression to the scope (#434)
- patch state written after an await in a delegated handler (#433)
- runtime: read getQuery from the request URL when the event carries no parsed query (#432)
- runtime: a block's wrapper is legal for its content, and its owner is found either way (#370)
- useViewTransition is a page global, so a page can call it without an import (#377)
- runtime: a top-level child receives its new props on a parent re-render (#369) (#431)
- runtime: keep component children when the parent re-renders, matched by position and tag (#368)
- halal: ignore machine-generated runs in the normalized variants (#424)
- cli: keep hand-maintained nitro config on deploy --force and name what it drops (#421)
- template: link the favicon templates/default already ships (#419)
- compiler: fail the build when a plugin file does not export a plugin function (#418)
- compiler: name the importing file when the server build rejects an asset suffix (#417)
- compiler: bundle a ?url import in the server build instead of externalising it (#416)
- cli: keep a compatibilityDate that lives in the nitro config a forced deploy rewrites (#415)
- runtime: report a configured serverOnly package as serverOnly when a call form forces clientOnly (#414)
- compiler: auto-import a name a script-less component uses in its template (#413)
- halal: name the variant behind a built-output hit (#412)
- compiler: resolve an enhancement's relative imports against the source tree (#411)
- compiler: report a declared package that no app file uses (#410)
- runtime: carry package modes into the generated client registry (#409)
- runtime: log a failed delegated handler to the console (#408)
- deploy: give the generated Dockerfile build the report signing secret (#407)
- client: inject a package's CSS when a client enhancement imports it (#404)
- deploy: keep the project's compatibilityDate when deploying nitro (#403)
- media: apply a configured assetMaxAge to image and video responses (#402)
- performance: make assetMaxAge and routePayloadNoStore reach the headers (#401)
- fonts: warn when a build leaves Google-hosted families to fonts.googleapis.com (#399)
- errors: keep the statusMessage a page threw (#398)
- icons: compile statically named icons at build time (#397)
- warn when an undeclared prop shadows a setup binding (#396)
- make useError available while an error page renders (#395)
- navigate on the origin the client actually runs on (#394)
- mark prerendered documents static so client navigation uses payload files (#393)
- warn when the client router is given a non-string target (#392)
- serve SVG sources directly and report the real image content type (#391)
- warn when a server handler uses an h3 helper resux cannot honor (#390)
- getRouterParam and setResponseStatus in server handlers (#389)
- blank generated names before the built-output scan (#388)
- getQuery reads the server event's parsed query (#387)
- warn when a page filename cannot be routed (#386)
- warn when a message catalog cannot be loaded (#385)
- warn when the i18n module is not registered (#384)
- guard diagnostics say whether a hit is generated or written text (#383)
- warn when the image builder is given an empty source (#382)
- warn when useSeoMeta is given a nested object (#381)
- useSeoMeta and useHead accept reactive input (#380)
- useI18n locale and dir unwrap in template expressions (#379)
- useAsyncData and useFetch resources unwrap their ref properties in templates (#378)
- useResuxImage is not a ref factory, and the guard iterates the real list (#375)
- useAeo is a page global, so a page can call it without an import (#374)
- warn when v-for is given a plain object in development (#373)
- runtime: TransitionGroup passes attributes through, from one shared prop list (#367)
- runtime: reject state created without a factory (#364)
- compiler: a child's own template reads its props by name (#366)
- server: answer with the status a page error asks for (#365)
- compiler: assign to a model member through the model, not a local copy (#363)
- compiler: infer template ref bindings through a composable variable (#362)
- compiler: bind defineModel to the template ref of the same name (#361)
- config: treat router as a recognised config key (#359)
- compiler: refuse `<KeepAlive>` and `<Suspense>` at compile time (#357)

### Changed

- The runtime size budget measures the code that ships. `distRuntimeTotalBytes`, the whole `dist/runtime` directory, is still printed by the runtime report and labelled as including source maps, but it is no longer budgeted: on `2eb2d25` it read 1,918,668 bytes and 1,097,350 of those were source maps, and the ceiling had been raised from 1,500,000 to 1,920,000 across fifteen commits to stay above them. The binding guards are `distRuntimeJavaScriptBytes`, which counts the built runtime JavaScript, and `distRuntimeDeclarationBytes`, tightened from 400,000 to 50,000, a real ceiling for the 44,097 bytes it covers today. (#423)

- deps-dev: bump tsdown from 0.23.7 to 0.23.8 (#346)
- deps: bump sharp to 0.35.6 on top of current main (#347)
- deps-dev: bump eslint to 10.16.0 on top of current main (#348)
- install ffmpeg from a pinned static build instead of the Ubuntu archive (#429)
- deps: move rollup to 4.70.1 so npm 10 can install the lockfile (#428)
- bound the ffmpeg install step so it fails in minutes, not at the job's limit (#427)
- runtime: raise the dist runtime budget to 1,920,000 and record why (#372)
- run the suite against an installed package (#360)

## [1.6.0] - 2026-12-07

Minor release. A link marks the route it points at, and an SFC `<Transition>` keeps its children.

### Added

- `<ResuxLink>` marks the link that points at the current route with `resux-link-active`. A link to a parent route stays marked on the routes nested under it, so `/blog` is active on `/blog/post-1`; the root link is active only on `/`; a path that only shares the prefix, such as `/blogging` for `/blog`, is not. The exact match also carries `aria-current="page"`, while a parent match does not, because the page is not that route. Query strings and hashes take no part in the match. `active-class="is-current"` picks another class for one link, and an empty `active-class` leaves that link unmarked. The class is decided during the server render, so the markup carries it before any script runs, and the client runtime re-marks the document on boot, after a route swap and after a patch that could have overwritten it, so a navigation that keeps the layout in place still highlights the right link. (#354)

### Fixed

- `<Transition>` and `<TransitionGroup>` written in an SFC keep their children. The compiler did not list them among the built-in boundaries, so it treated them as user components, moved their children into the default slot and rendered an empty boundary: a page using either lost the element entirely. They are handled like `Teleport` now. Present since 1.4.9, in 1.4.12, 1.5.0 and 1.5.1. (#355)

## [1.5.1] - 2026-12-07

Patch release. A module that names the config key holding its options now receives them.

### Fixed

- A module that declares `meta.configKey` gets the project's top-level key of that name as its options. Before, a project that wrote `modules: ['resuxjs/seo']` with `seo: { siteUrl: 'https://example.com' }` built cleanly and produced no `sitemap.xml` and no `robots.txt`, because a specifier entry was given an empty options object and the key was never read. The same project now writes both files. `resuxjs/aeo`, `resuxjs/geo` and `resuxjs/i18n` behave the same way for `aeo`, `geo` and `i18n`; i18n was the quietest case, since `i18n` is a recognised key, so the setup was dropped without even a warning. (#352)
- A tuple keeps working, and its options win over the key on a collision: the key supplies what the tuple leaves out, and the tuple supplies what it names. (#352)
- The unknown-config-key warning no longer names a key that a loaded module claims through `meta.configKey`, so a correct setup does not warn about `seo`, `aeo` or `geo`. (#352)

## [1.5.0] - 2026-12-07

Minor release. Adds the `resuxjs/seo`, `resuxjs/aeo` and `resuxjs/geo` packages, and makes the media endpoints refuse a transform they cannot perform instead of answering with something else.

### Breaking change

- `/__resux/video` refuses `w`, `width`, `h`, `height`, `fit`, `mode`, `fallback` and `original` with `400 Unsupported video parameter "w". Accepted parameters: src (or url), f (or format), q (or quality), cache (or c).` The endpoint has no resize, crop or fallback path, so those parameters used to be accepted and ignored: measured on a fixture serving a 36-byte source, `?src=/media/clip.mp4&w=100` answered `200` with the same 36 bytes, byte for byte. A request that passes one of them now gets a refusal instead of an unchanged file. (#349)

### Added

- `resuxjs/seo` writes `sitemap.xml` and `robots.txt` from the route manifest the compiler already resolved, with include and exclude patterns, explicit URLs for dynamic pages, an optional `lastmod`, and robots allow, disallow and sitemap lines. It also emits hreflang alternates from the i18n languages. (#321)
- `resuxjs/aeo` writes `llms.txt` from the route manifest, writes `llms-full.txt` from the rendered pages after the build (or serves it at request time on a server target), and adds page-level JSON-LD and canonical links through `useAeo()`. (#322)
- `resuxjs/geo` sets what the AI crawlers named in `robots.txt` may fetch (`aiCrawlers: 'search-only'`) and reports what a crawler that does not run JavaScript receives from each page, including the answer-time agents `robots.txt` cannot stop. (#326, #327)
- `resux check --ai-delivery` prints that delivery report from the last build's `.output/public`. (#326)
- Modules can serve their own routes through a `nitro:handlers` hook. The entries are written into `nitro.config.ts` ahead of the Resux catch-all, and the block is rebuilt every build, so a module that stops contributing leaves no route behind. (#324)
- `<ResuxIcon>` in a template takes `color` and `unstyled`: the glyph can be coloured without a wrapper, and the default class can be dropped. (#337)

### Changed

- `compatibilityDate` in the project config is written into the generated `nitro.config.ts`. Before, the generated file carried the same date whatever the config said. A project that sets no date keeps the date Resux has always written. (#344)
- A `cache`/`c` value on the image and video transform endpoints sets the response lifetime, and a cache hit answers the lifetime the request asked for rather than the one left on the stored entry. Measured on the generated video path: an entry stored with `c=3600` answered a later `c=7d` request with `public, max-age=3599` before and `public, max-age=604800` with `x-resux-cache: hit` now; the other direction went from `public, max-age=604799` to `3600`. (#342, #350)
- An inline head script whose `'sha256-...'` hash the Content-Security-Policy lists is kept instead of dropped, and `getInlineScriptCspHash()` from `resuxjs/runtime/resume-csp` returns that hash for a given source. (#320)
- `builder` and `serverBuilder` are checked against the values Resux supports. Any other value now fails at config resolution with a message naming the field and the supported value, where it used to be accepted and then ignored by a pipeline that never read it. (#345)
- The `packages` config keys Resux never read (`external`, `noExternal`, `transpile`, `optimizeDeps`, `aliases`, `guards`, `diagnostics`) are gone from the type, so setting one is a type error instead of a key that does nothing. (#336)
- `loading="lazy"` images that need nothing from the runtime are left to the browser instead of being managed by the runtime. (#330)
- Standalone `useRoute` and `useRuntimeConfig` read the setup context. (#323)

### Fixed

- A configured image fallback is served by the endpoint when the source or the transform fails: the transform URL carries `fallback=`, and the answer is the fallback bytes with `x-resux-image-fallback: 1` and a one-minute cache lifetime. Before, the endpoint answered its JSON error. (#333)
- A transform value supplied explicitly is honoured exactly or refused with a 400 naming the value and the accepted set. Measured: `w=99999` used to become `w=8192`; it is now refused, and a quality outside the range is no longer rounded into it. (#335)
- An image format the endpoint cannot produce is refused with a 400 naming the available formats, instead of answering with bytes that are not that format. (#334)
- Page text for answer engines comes from the body, never from text in `<head>`. (#341)
- `v-for` and `v-if` on `tr`, `td`, `th`, `thead`, `tbody`, `tfoot`, `caption`, `col` and `colgroup` render as comment ranges, so table rows update. The HTML parser used to remove their `<span>` wrapper from the table, and patches never found the block again. (#329)
- Halal Core's card-dumps rule matches whole words, so an icon class such as `dumpster` no longer trips it. (#319)
- The build warns about a config key the framework never reads, and about a `<ResuxIcon>` with no name. Both used to pass silently. (#339, #338)

### Internal

- Dependency bumps (nitropack, the Vue/Vite toolchain, fontless, `@types/node`) and test-harness work: per-fixture temp directories, the site-types fixture covering `ResuxImg`, `useAsyncData` and `resux:i18n`, the blog fixture shipping zero JavaScript, the video cache matrix, and the fallback refusal ordering. (#332, #315, #261, #259, #325, #328, #331, #343, #340)

## [1.4.12] - 2026-12-05

Patch release. The Halal response scan is faster, and the built-in layout style no longer needs an inline style attribute.

### Changed

- The request-time Halal response scan is faster and its default size limit is higher. `halalAI.runtimeScanMaxCharacters` now defaults to 500,000 characters (was 256,000). A body over the limit is still refused, so nothing passes uninspected. Measured on a 950,000-character server-rendered page: the first scan took 6.2 s before and 2.4 s now; scans of later requests for the same body still come from the cache.
- Wrappers that Resux adds for `v-if`, `v-for` and transitions no longer carry an inline `style="display: contents"`. The built-in style block now holds one rule for `[data-rx-block]`, `[data-rx-child]` and `[data-rx-contents]`, so the wrappers still do not affect layout, and a strict CSP no longer needs `style-src 'unsafe-inline'` for them. The built-in style block has a stable SHA-256 hash, exported as `getBuiltinStyleCspHash()`. Measured in Chrome on a page with flex and grid containers, `v-if`, `v-for`, components and a transition: element positions, sizes and computed display are identical before and after in all four states checked.

### Fixed

- A response body that is one long run of letters (for example 64,000 characters of "a") no longer holds the server for seconds. The email redaction step that runs on every scanned body took time that grew with the square of the run (2 s at 64,000 characters; over 25 s at the old 256,000 limit). It now takes about 0.1 s at 256,000 and finds exactly the same addresses.
- The text variants the keyword rules scan (lookalike letters and leetspeak) are produced faster. The variants themselves are unchanged, checked against the previous code on 40,000 random texts.

## [1.4.11] - 2026-12-04

Patch release. The Halal built-output scan no longer refuses builds over words inside installed packages.

### Fixed

- The Halal built-output scan no longer fails a build on words inside installed packages. The client build records which chunks it built only from files under `node_modules` (with the SHA-256 of each chunk), and the scan skips the keyword rules for exactly those chunks while their bytes still match. A chunk that holds any module the project wrote, a chunk whose bytes changed after the build, and every other file in `.output` are scanned as before. Before, a full syntax-highlighter language bundle (highlight.js) made `resux build` ask for a review approval.
- A built-output hit now prints the file and character offset of each match, never the matched text, so a hit that looks random can be found in an editor.

## [1.4.10] - 2026-12-04

Patch release. Halal Core's AI review fails closed, and the Halal scanner gained built-output, blocklist and compound checks. Serverless functions now carry the runtime's dependency tree.

### Changed

- Halal Core's AI review now fails closed. Once an AI endpoint or key is configured, the runtime guard holds the content (`review_required`, not rendered) whenever the review cannot complete: a missing endpoint or key, a bad endpoint, a network error, a timeout, an HTTP error, an empty answer or a malformed answer. Before, dynamic content that did not require AI passed on local rules alone when the AI call failed. The failure reason names the cause and never repeats the model's text. `requireForDynamicContent: false` and `requireForAds: false` no longer let a failed review through. A build with the optional second opinion enabled now names the cause in its review reason and fails if the check throws. A project that never configured AI is unchanged.

### Added

- The Halal scanner now catches the guarded short stems (`riba`, `zina`, `betting`, `hitman`) glued into made-up compounds like `ribadeals` or `bettingexpert`, which no word-boundary rule or affix list could name. A run of letters is flagged only when its whole length parses into real words plus a stem, so Guariba, abetting and Whitman stay clean. Hits map to the stem's usual category and action, and the check can be switched off with `halalAI.scanSegmentedStems: false`.
- The Halal scanner now matches domains found in scanned text against a bundled list of known gambling, adult and scam services. A link to a listed service (or any of its subdomains) is flagged with its content category and blocked by default, even when the service name carries no keyword the pattern rules would catch. Policy category overrides apply the same way as for content hits, and the check shares the `halalAI.scanExternalLinks` switch with the existing endpoint patterns.
- `useState`, `useAsyncData`, `useFetch`, `useHead` and `useSeoMeta` can now be imported from the package root (`import { useState } from "resuxjs"`), so plain modules outside `<script setup>` can use them. Each delegates to the component setup currently executing, the same scope the auto-imported global uses, on the server and in the browser.
- Request bodies can now be checked with the Halal keyword rules before a handler sees them. A route opts in with `routeRules: { "/api/form": { halalScanBody: true } }`; the server reads the body, withholds it with status 451 when it matches a blocked or review-required pattern, and the handler's `readBody(event)` keeps working either way. Handlers that want an explicit check can call the new `readHalalBody(event)` from `resuxjs/halal`, the halal-checked twin of `readBody`, which throws a 451 error for flagged content. Neither path echoes the flagged text back.
- The server now scans responses at request time with the Halal keyword rules, closing the gap where content that only exists at run time (database rows, external API data, echoed input) never passed a check. Rendered HTML pages and server-handler results (strings and JSON) are evaluated before they are sent. A response that matches a blocked or review-required pattern is withheld with status 451 and a safe body that does not echo the flagged content; warnings are served and logged. Verdicts are cached by content hash (up to 1000 unique bodies), so a repeated response costs nothing. Bodies over 256,000 characters are refused rather than passed uninspected. Turn the scan off with `halalAI.runtimeScan: false`; change the size limit with `halalAI.runtimeScanMaxCharacters`. The AI classification layer is not wired into response scanning yet.
- The Halal scanner now also judges each installed dependency by what its own package.json says: the description and keywords go through the keyword rules, not only the package name. A dependency whose metadata promotes gambling, riba, adult content, intoxicants or fraud blocks the build like any other hit.
- The Halal scanner now runs a final pass over the built `.output` after `resux build`, so bundled dependency code (which the source scan skips inside node_modules) is checked against the keyword rules. Because libraries can contain dictionary words, output hits are review-required and need a signed `review-approval.json`, never an automatic block; an explicit category action in the policy still wins. Turn the pass off with `halalAI.scanBuiltOutput: false`. The framework's own rule dictionaries, which a serverless target such as Cloudflare bundles into the server file, are not reported: the package build records a hash of every run of literals, names and comments in Resux's own Halal Core files (`dist/halal-core/scanner/framework-runs.json`), and only runs that match the recorded hashes are left out of this pass. A rule file edited after the build no longer matches and is scanned, and so is every other line of code. Source maps are not scanned by this pass.

### Fixed

- `navigateTo(to, options)` now accepts `replace` and `viewTransition`, matching the routing guide. Before, the options type only allowed `statusCode`, so TypeScript rejected the documented `navigateTo('/x', { viewTransition: true })`. On client-side navigations a middleware redirect still replaces the history entry by default; pass `replace: false` to push a new entry, and `viewTransition` to control the animated swap. Server-side redirects are unchanged HTTP redirects.
- A serverless function (Vercel, Netlify) could ship without a package the framework runtime imports, and fail at run time with a missing module. `resux build` now copies the dependency tree the runtime entry reaches into each function, minus build-only libraries, which the framework lists under `deploy.buildOnlyDependencies` in its own package.json. The copy adds about 1.2 MB raw (310 KB gzip) to each Vercel and Netlify function (measured).
- A template handler that reaches for a Vue instance property now says what Resux supports instead of pointing at a global that does not exist. `@click="$emit('save')"` failed with `Handler "__rx_inline_0" captures "$emit", which is not resumable in Resux ... access it via "globalThis.$emit"`; it now reads `"$emit" is not available in Resux templates. Instead, declare the event in <script setup> with const emit = defineEmits(["save"]) and call emit("save") from a top-level function.` `$attrs`, `$slots`, `$refs`, `$props`, `$el` and `$parent` get the same treatment, and a capture that is not a Vue instance property keeps the resumability message unchanged.
- A clean build could fail the Halal built-output scan by chance. Nitro writes a content-hash ETag (a 27-character base64 string) for every bundled asset into the server file, and the four letters of a child-safety term, in mixed case, turned up inside one. The scan now ignores the ETag value in the exact shape Nitro writes it (hex size, dash, 27 base64 characters, then the mtime field). No rule changed: the same letters as real text, or inside a string that only imitates an ETag, are still flagged.

## [1.4.9] - 2026-12-03

Patch release. A page that imports `googleFont` or `localFont` no longer breaks a serverless deployment, and the Halal scanner now reads every byte of every text file and flags text it cannot compute at build time.

### Added

- The Halal scanner now flags code that builds or runs text it cannot compute at build time: `eval`, `new Function`, `import()` of a data URL, and `atob`, `String.fromCharCode` or `Buffer.from(..., "base64")` on run-time values. These become review-required hits, so a project using them needs a signed `review-approval.json` to build. Literal-only versions were already decoded and scanned, and stay unflagged. The check can be tuned with the `dynamicCode` category or switched off with `halalAI.scanDynamicCode: false`.

### Fixed

- A page that imports `googleFont` or `localFont` from `resuxjs/fonts` no longer crashes a serverless deployment that ships the published package as-is. `resuxjs/fonts` used to import its build-time libraries (`fontaine`, `fontless`) at the top of the module, so every runtime load of the entry needed them installed and packaged. Vercel copies the framework package into the function without them, so the first request failed with `Cannot find package 'fontaine' imported from .../resuxjs/dist/fonts/index.js` and every page returned 500. Both libraries now load only when the build-time paths run, and the fonts module's `setup` is async (the framework already awaits module setup).
- The Halal scanner now reads every byte of a file. Before, a file over 20 MB had only its first and last 10 MB scanned, so the middle was unchecked. A file over 100 MB now stops the scan with an error that names the file, and the build fails, instead of being partly skipped.
- The Halal scanner now reads every text file, whatever its extension, including extensionless files. Before, only a fixed list of extensions was scanned, so a blocked word in a `.php`, `.py`, `.ini`, `.mdx`, `.po` or `.properties` file was never seen. Binary is decided by content (magic numbers and NUL bytes), not by name, so images, fonts and archives are still skipped, and a text file behind an unusual extension is still scanned.

## [1.4.8] - 2026-12-01

Patch release. `resux start` serves interactive pages again, the Halal scanner checks strings built from literals, and type-only imports in `<script setup>` no longer break the server render.

### Fixed

- The Halal scanner now also checks words that the code builds from literals, such as `"ca" + "sino"`, template strings, `atob(...)`, `Buffer.from(..., "base64")`, `String.fromCharCode(...)`, `split/reverse/join` and `replace` on literal text. The scanner works out these values from the source without running any code and scans the result. Values that exist only at run time (environment, network, user input) are still outside what a source scan can see.
- `resux start` and `resux preview` now serve the hashed handler, plugin, middleware and island files from `/__resux/runtime/<folder>/`. In 1.4.7 the page referenced those URLs but the server only answered the older `/__resux/<folder>/` paths, so every handler, plugin and island request returned 404 and interactive pages did nothing in the browser. `node .output/server/index.mjs` was not affected.
- `import type { X }` and `import { type X }` in `<script setup>` no longer become setup bindings. Before, the server render threw `ReferenceError: X is not defined` and the page returned 500, for example with `import { type VerificationCodeProps } from 'resuxjs/ui'`.
- `resux build` now always produces production client output. With `NODE_ENV=development` (exported in a shell or CI, or set in `.env`) the Vue plugin used to emit dev-mode islands that were 41 KB larger and carried the build folder path. The build now sets `NODE_ENV=production` and prints one line when it overrides `development`.
- New apps now link their `public/favicon.svg` in `resux.config.ts`. Before, the scaffold shipped the file without a link, so every browser asked for `/favicon.ico` and got a 404 on each first visit.

## [1.4.7] - 2026-12-01

Patch release. Builds are reproducible (the same source gives the same hashes in any folder), the Halal scanner catches escaped and split words, and the production server checks the Halal report when it boots.

### Fixed

- The Halal scanner now also checks text with JS unicode and hex escapes, CSS escapes, URL encoding, and words split by HTML comments or inline tags. A blocked word written only that way is flagged like the plain word.
- Browser modules no longer contain the absolute path of the folder the app was built in. The same source built in two different folders now produces identical entry hashes and identical bytes. The first deploy after this change is a cold cache because entry hashes change once.
- The production server now checks the Halal report when it boots. Before, `node .output/server/index.mjs` printed `Listening` and ran the check on the first request, so a tampered or unverifiable report ended the process after it had started accepting connections. Now the process exits during startup. The rules are unchanged: with a signing secret (or `RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED=true`) an invalid report stops the server, and with neither it only warns. The check is registered through a generated `.resux-nitro/plugins/resux-halal-guard.ts` and an updated `nitro.config.ts`. A `nitro.config.ts` with a custom `plugins` list is not changed and keeps the check on the first request.

## [1.4.6] - 2026-12-01

Patch release. Handler, plugin, middleware and Vue island modules are served from content-hashed immutable URLs again, so returning visitors reuse them from cache. `resux build` no longer prints the client Vite config.

### Fixed

- `resux build` no longer prints the full client Vite config as JSON to the console on every build.

### Changed

- Handler, plugin, middleware and Vue island modules are emitted under content-hashed names in `/__resux/runtime/` (for example `/__resux/runtime/handlers/m4.CY57ABBi.mjs`), the folder that is already served `public, max-age=31536000, immutable`. The manifest, the resume boot data and `client-enhancements.mjs` reference the hashed URLs, so a returning visitor reuses unchanged modules from cache and gets a changed module on the next load. The old fixed URLs (`/__resux/handlers/*.mjs`, `/__resux/plugins/*.mjs`, `/__resux/middleware/*.mjs`, `/__resux/vue-islands/*.mjs`) still exist as thin `no-store` re-exports of the hashed files, so HTML cached by an earlier release keeps working and both URLs share one module instance. `/__resux/runtime-client.mjs` and `/__resux/client-enhancements.mjs` stay fixed-name and `no-store`.

## [1.4.5] - 2026-12-01

Patch release. Cache headers no longer let a returning visitor keep a previous deploy's modules, a blocked media chunk no longer throws, and the static target prerenders from the current config. The compiler also warns about teleport targets the server does not render. The runtime size budgets pass.

### Fixed

- A browser that blocks or fails to load the lazy media chunk no longer gets uncaught dynamic-import errors. The page stays as rendered (images and videos keep their server markup), the runtime logs one `[resux] Media chunk failed to load` warning, and a later media event retries the load.
- `resux build`, `prepare` and `dev` rewrite the `prerender` block of `nitro.config.ts` for the static target only after the compiler has run, so they use the current `deploy.target` and routes. Before, the first step read the previous build's compiled config: after switching from `static` to another target, the next build still rewrote `nitro.config.ts` and prerendered pages. `resux check --fix` no longer rewrites the prerender block.
- Lazy chunk files under `/__resux/chunks/` are served `public, max-age=31536000, immutable` instead of `no-store`. Every file in that folder carries a content hash in its name, so a rebuild that changes a chunk writes a new URL and the old one returns 404. New and existing Nitro configs get the rule during prepare and build; unhashed paths keep `no-store`.

### Changed

- `/__resux/handlers/**`, `/__resux/plugins/**`, `/__resux/middleware/**`, `/__resux/vue-islands/**`, `/__resux/runtime-client.mjs` and `/__resux/client-enhancements.mjs` are served `no-store` instead of a year-long `immutable` cache. Their file names stay the same between builds, so a returning visitor could keep a previous deploy's component, plugin, middleware, island or client entry module. Existing Nitro configs are updated during prepare and build. Only content-hashed paths keep the long cache.
- The compiler warns once per file and target when a `<Teleport>` has a literal `to` other than `#teleports` (and no `disabled`). Only `#teleports` puts the teleported content in the server HTML. Content for `body` or any other target is placed by the browser, so it is not seen without JavaScript or by crawlers. The warning runs at compile time (dev and build). Nothing is added to the runtime or the browser.
- The scaffolded `DEPLOYMENT.md` uses the real scripts: `NITRO_PRESET=<provider> npm run build` and `node .output/server/index.mjs`. It referred to `build:nitro` and `start:nitro`, which the scaffold does not define.

## [1.4.4] - 2026-12-01

Patch release. Server handlers now get the documented event in Nitro production builds, and a missing resource returns the handler's 404 instead of a 500. The browser runtime uses a content-hashed URL and loads image/video handling separately. Teleport stays eager, with no timing change.

### Fixed

- `event.params` works in Nitro production builds. Nitro's native route scanner previously registered server handlers separately and passed them a raw h3 event. Resux now owns `server/api` and `server/routes`, so handlers receive `{ path, method, query, params, node }` in production as they do through the Resux dispatcher. Existing Nitro configs get the route-ownership rules during prepare/build. Server plugins still run.
- A handler that throws an HTTP error returns that status instead of turning every error into a 500 page. `createError` is auto-imported in server handlers and middleware without overriding explicit imports or local declarations. A missing product can return 404; bad input can return 400. Error responses are JSON. Messages and data are included for 4xx errors, not 5xx errors.
- Exports from `server/utils` are auto-imported into server handlers and middleware, as documented. Previously those names could fail at request time. Only names used in the file are imported, and local declarations win.
- Generated auto-import declarations are typed globals, and `resux prepare` links them from `env.d.ts`, so strict TypeScript checks can find project auto-imports. Unsupported h3 helper globals introduced during development of this release were removed before release. Use `event.params.id`, not `getRouterParam(event, "id")`, in Resux handlers.

### Changed

- Production runtime URLs include a content hash, recorded in the server manifest and resume boot data. A browser no longer keeps the fixed-name runtime for a year across upgrades. The old fixed URL remains a one-line import of the hashed entry, so old and new HTML use the same runtime instance. The inline bootstrap text and its CSP hash stay unchanged.
- Managed image/video code is a separate lazy chunk. Source-gzip budget measurements: eager runtime 78.4 KiB, down from 91.2 KiB; lazy media 13.7 KiB; combined 92.1 KiB; resume bootstrap unchanged at 5.0 KiB. These are generated-source metrics, not network transfer sizes. The gateway adds about 0.9 KiB combined. Media setup now completes after the chunk loads; incoming media events are captured and replayed. Teleport was deliberately left eager to preserve immediate placement.
- Module-level reactivity initializers are marked pure so unused imports can be dropped. Measured standalone rolldown bundles: `useRoute` 3,497 to 1,315 B gzip, `createError` 3,627 to 1,449 B, `watch` 3,134 to 1,250 B. These are individual helper bundles, not the generated page runtime.
- New Nitro configs enable `compressPublicAssets: true`, producing compressed public assets. Existing projects keep their config and must add that setting themselves.

### Correction about `resux init`

#269 changed the config generator, but initially missed the template copied by `resux init`. #270 fixed that template too. 1.4.4 includes compression in both paths. Earlier compression measurements were taken before the media split and must not be presented as the final 1.4.4 chunk sizes.

## [1.4.3] - 2026-11-30

Patch release. It fixes how server handlers behave in the built output and in static builds, adds `.json` imports for server handlers, and passes attributes through a root component. Install it with `npm install resuxjs@1.4.3`.

### Added

- Server handlers, server middleware, server plugins and the project files they import can import a `.json` file, for example `import data from "./data.json"`, when the file sits inside `pages`, `components`, `layouts`, `server`, `plugins`, `middleware`, `islands`, `composables`, `utils` or `shared`. These are the folders Halal Core reads, so the file is scanned like the rest of the source (and can be allowed by hash like any data file). The file is copied into the build output and imported with a JSON import attribute. A `.json` anywhere else, behind a symlink, under `node_modules` or larger than the 20 MB scan cap still fails the build with a message that says so.
- `createError` accepts `statusMessage` (also in the `ResuxError` type) and keeps it on the error. It used to be a TypeScript error and was dropped at runtime.

### Fixed

- A component whose only root is another component now passes the attributes and listeners written on its tag to that component's root element, as Vue does: `<Card class="x" id="y" />` with `Card.resux` rendering only `<Panel />` puts `class` and `id` on Panel's root, on the server and when the browser creates the component. It stays dropped, with the existing warning, when the root component has `v-if`, when the inner component has several roots or `inheritAttrs: false`, and for `<component :is>` roots. The client runtime grows by 0.5 KiB (91.0 to 91.2 KiB gzip) and the resume bootstrap is unchanged.
- Relative `/api` fetches during server render now call the Nitro handler in process, so a static prerender no longer bakes `fetch failed` into the page when the page loads data from its own `/api` route. Without a registered local fetch (a handler generated by an older version, or plain Node) the fetch goes over HTTP to the request origin as before.
- An existing project's generated `.resux-nitro/handler.ts` from an older Resux version is now replaced with the current one when it is unchanged, so relative `/api` fetches during server render and static prerender use the in-process Nitro handler without regenerating the file by hand. A handler that was edited is never touched.
- Server handlers that import `@/...` or `~/...` now resolve them in the built Nitro output (`node .output/server/index.mjs`), not only under `resux start`. The generated `nitro.config.ts` sets the aliases, and an existing project's file gets them on `resux prepare` or `resux build` unless it already has an `alias` key.
- A server handler that imports a project file that is not code now fails the build early with a message that names the handler, the import and the file type, instead of an unresolved-import error that points at the compiled copy.
- When a build made without `RESUX_HALAL_REPORT_SIGNING_SECRET` is rejected by `resux start` or `resux preview`, the build warning and the error now say how to fix it. This changes messages only, not the Halal checks.

### Changed

- A component with another component as its root and attributes on its tag now logs one server warning when they cannot be passed on (the root component has `v-if`, the inner component has several roots or `inheritAttrs: false`, or the root is `<component :is>`).

## [1.4.2] - 2026-11-29

Patch release. State that cannot survive a resume is now rejected, and two silent drops now warn. Install it with `npm install resuxjs@1.4.2`.

### Fixed

- `useState`, `useGlobalState`, `useAsyncData` and named refs now throw on the server when the value holds a `Map`, `Set`, `WeakMap` or `WeakSet`, nested or inside a `toJSON` result, including one from another realm. These used to serialize as `{}`, so a resumed page found an empty object. The error names the key and the path. For `useAsyncData` it lands in `error`. Server only, about 0.3 ms per 1000 nested objects.

### Added

- The compiler warns once per component tag and file when a component with slot content sits inside `v-for`, because its state restarts when that content changes.
- A component with more than one root element that receives attributes or listeners on its tag now logs one server warning per component, because they are dropped.

## [1.4.1] - 2026-11-29

Patch release. Components without `:key` inside `v-for` keep their state when the block first re-renders. Install it with `npm install resuxjs@1.4.1`.

### Fixed

- A component inside a `v-for` or `v-if` block without `:key` no longer loses its local state the first time the block re-renders in the browser. The server marks such children with their position among same-tag siblings and the browser matches them by position, like Vue without `:key`. With a reorder the state stays at the position, not with the item. Keyed output is unchanged. For 100 unkeyed items in one list the server HTML grows by about 36 bytes per child.

### Added

- The compiler warns once per component tag and file when a component inside `v-for` has no `:key`, including `<component is>` and components inside slot content.

## [1.4.0] - 2026-11-29

Minor release. Halal Core stops blocking place names that contain a short stem, and a project owner can allow named data files by hash. Install it with `npm install resuxjs@1.4.0`.

### Fixed

- Halal Core no longer blocks place names and surnames that only contain a short stem. `riba`, `zina`, `betting` and `hitman` now match as words (and as separated, camelCase or listed glued compounds), so Guariba, Palazzina, Bettingen and Whitman pass. All other keyword rules still match as substrings.

### Added

- A project owner can list named `.json` and `.csv` data files in `resux.halal-allow.json`, bound to the file's SHA-256 hash. The file is skipped by the keyword scan, and every applied entry is listed in the signed Halal report. A changed file is scanned again.

## [1.3.0] - 2026-11-29

Minor release after 1.2.3. It adds a way to run Resux pages under a Content Security Policy that does not allow `'unsafe-inline'` for scripts. Resumability is unchanged. Install it with `npm install resuxjs@1.3.0`.

The HTML of interaction pages changed shape. The state payload is now `<script type="application/json" id="__rx_payload">` and the bootstrap reads a small JSON block (`id="__rxb"`) before a fixed module script. Code that read the old inline `__RESUX__` assignment out of the HTML will need to read the JSON block instead. The `nonce` option still works.

### Added

- `getResumeBootstrapCspHashes()` from `resuxjs/runtime/resume-csp` returns the two `'sha256-...'` sources (pages with and without deferred targets) to put in `script-src`. It works for static and prerendered output too. `style-src` still needs `'unsafe-inline'`, the dev reload script is not covered, and your own inline scripts need their own hash or nonce.
- A real Chromium check under a strict CSP (`scripts/test-strict-csp.mjs`): the counter and a teleport page resume with zero violations, and a policy without the hashes is blocked.

### Size

Measured: bootstrap for `["click"]` 4262 B to 4352 B (gzip 1445 to 1486); deferred bootstrap 11834 B to 11949 B (gzip 3145 to 3195); client runtime gzip 90.7 KiB to 90.8 KiB; about +185 B per interaction page.

## [1.2.3] - 2026-11-29

Patch release after 1.2.2. It closes one more way to skip the Halal Core build scanner. No new API and no removed behavior. Install it with `npm install resuxjs@1.2.3`.

Halal Core can now block builds that 1.2.2 let through: a blocked word in a file that `.gitignore` lists, or in a folder named `build` or `dist`, inside a source folder used to pass. That is the intended fix, so a build that relied on it will now stop.

### Security and Halal Core

- The Halal Core build scanner now reads files that `.gitignore` lists, and folders named `build` or `dist`, inside `pages`, `components`, `layouts`, `server`, `plugins`, `middleware`, `islands`, `composables`, `utils` and `shared`, because the build bundles those files. Before, a page such as `pages/build/x.vue` or a gitignored `pages/x.vue` was never scanned while the build still included it. `node_modules`, `.git`, `.github`, `.resux`, `.nitro` and `.output` are still skipped everywhere, and outside those ten folders `.gitignore`, `build` and `dist` are still honored. Build-time only, no runtime size change.

## [1.2.2] - 2026-11-29

Patch release after 1.2.1. It closes one way to skip Halal Core, makes the build scanner read more of a project, and adds one optional Halal Core setting that is off by default. No removed behavior. Install it with `npm install resuxjs@1.2.2`.

Halal Core can now block builds that 1.2.1 let through: a project with a blocked word in `public/`, in a CSS or SVG file, or after the first 100 KB of a file used to pass. That is the intended fix, so a build that relied on it will now stop.

### Security and Halal Core

- Halal Core guards (build, dev, preview, production server, deploy) no longer skip themselves when `NODE_ENV=test` or `VITEST` is set. Before, `NODE_ENV=test resux build` built a blocked project without any Halal check. Tests now call the real guards.
- Halal Core: optional model second opinion on ambiguous build-time hits (`halalAI.secondOpinion`, off by default). It runs only on a `warning`, can only move it to `review_required`, never allows or lowers anything, fails closed on any endpoint, timeout, schema or low-confidence problem, treats scanned text as untrusted data, and records the model id, prompt hash and verdict in the signed report. See `docs/halal-runtime.md`.
- Halal Core build scanner now reads `public/` and `assets/`, more text file types (CSS, SVG, XML, YAML, CSV, TSX, JSX and others), and whole large files instead of only the first 100 KB (chunked, with a 20 MB head-and-tail cap). Embedded base64 is decoded and scanned when it is text and ignored when it is binary, so an image cannot trigger a rule by chance. A project that hid content in `public/` or past 100 KB used to pass and is now checked. See `docs/halal-runtime.md`.

## [1.2.1] - 2026-11-28

Patch release after 1.2.0. It fixes how server rendering writes void elements and makes the Halal Core keyword rules much harder to bypass. No new API and no removed behavior. Install it with `npm install resuxjs@1.2.1`.

Halal Core now blocks some text that 1.2.0 let through (spaced, lookalike-letter, entity-encoded, leetspeak and string-split spellings of blocked words). That is the intended fix, so a build that used such a spelling will now stop.

### Fixed

- Server rendering no longer writes a closing tag for void elements. `<img>`, `<br>`, `<input>`, `<hr>` and the other void elements (`area`, `base`, `col`, `embed`, `link`, `meta`, `param`, `source`, `track`, `wbr`) used to come out as `<br></br>`; browsers read the stray `</br>` as a second line break. They now render as `<br>`, and the self-closing form `<br />` in a template gives the same result.
- Halal Core: `baccarat` is now judged by context. The perfume "Baccarat Rouge 540" and baccarat crystal no longer block a build when a fragrance or crystal word is next to the term and the text has no gambling signal. A bare `baccarat`, or any gambling signal in the same text, still blocks. Every other gambling word stays a hard block. Build-time only.
- Halal Core keyword rules now also match normalized text: zero-width and invisible characters, diacritics, lookalike Cyrillic and Greek letters, HTML entities, letter spacing, leetspeak and string-literal concatenation or `.join('')` no longer hide a match. Added `wagering` and Arabic gambling terms. Build-time only, no runtime size change.

## [1.2.0] - 2026-11-28

Minor release after 1.1.0. It adds `v-for` over a number literal and array `v-model` on checkboxes, makes radios follow Vue, and fixes two rendering problems: a static `class` next to `:class`, and `v-model` on `select`. No existing behavior is removed. The client runtime grows by 1.0 KiB (429.7 to 430.7 KiB, gzip 90.3 to 90.7 KiB) and the resume bootstrap stays at 13.6 KiB. Install it with `npm install resuxjs` or `npm create resuxjs@latest`. Resux requires Node.js `>=22.19.0`.

### Added

- `v-for` accepts a plain integer literal, like Vue and Nuxt: `v-for="n in 3"` renders 1, 2 and 3. The compiler expands the literal into an array, so the runtime and the resume script are unchanged. `v-for="n in 0"` renders nothing. The limit is 1000 items (a larger literal is a compile error). A number held in a variable or an expression is not supported, use an array. A literal that is not a plain whole number (`-3`, `2.5`, `1e3`, `007`, `0x10`) is a compile error.
- `v-model` on checkboxes and radios now follows Vue. A checkbox whose model is an array adds its value to the array when it is checked and removes it when it is unchecked (the array is copied and assigned back, and values are compared with `===`). The value is the checkbox's `value` attribute, its `:value` expression, or `"on"`. A checkbox whose model is not an array still holds a boolean. A radio is checked when `String(model) === String(value)`, and picking it sets the model to its value. The server HTML has the right boxes and radios checked. Before, a checkbox model could only be a boolean, and `v-model` on a radio bound the model to the radio's `value` attribute, which replaced the radio's own value. It is a compiler change: the runtime and the resume bootstrap are the same size. `Set` models, `true-value`/`false-value` and the `.number` modifier are not supported.

### Fixed

- A native element with both a static `class` and a `:class` (or `v-bind:class`) now renders one `class` attribute with both values, like Vue (`<div class="s" :class="{ on: yes }">` gives `class="s on"`). Before, it rendered two `class` attributes, `class="s" class="d"`, which is invalid HTML, and the browser kept only the first. The compiler now folds the static classes into the bound class, so SSR and the browser patch use the same single attribute. The runtime does not change. Components keep the existing class fallthrough rules.
- `v-model` on a `<select>` now shows the right option. The server HTML marks the option that matches the bound value as `selected` (also for options made by `v-for`, options inside an `optgroup`, and the empty-string option), and so does the HTML the browser builds for new blocks. Before, a select whose ref started as `b` showed its first option, with or without JavaScript, until the user picked something. The model wins over a `selected` written on another option. A select with `multiple` is not changed.
- A bound `value` that becomes an empty string now clears the field in the browser. Before, setting a `v-model` ref back to `''` (for example `form.name = ''` after a submit) left the old text in a text input and the old option in a select, because the browser only removed the `value` attribute and did not reset the live value.

## [1.1.0] - 2026-11-28

Minor release after 1.0.0. It adds attribute fallthrough on component tags and fixes four problems in server routes and server-rendered children. No existing behavior is removed. Install it with `npm install resuxjs` or `npm create resuxjs@latest`. Resux requires Node.js `>=22.19.0`.

### Added

- Attributes written on a component tag that the child does not declare as props now fall through to the child's root element, like Vue: `class` and `style` are merged (the child's own first, then the parent's), and `id`, `aria-*`, `data-*` and any other attribute are set on the root. A declared prop (`defineProps`, `defineModel`) is read as a prop and not repeated on the root, and `defineOptions({ inheritAttrs: false })` turns the fallthrough off. A child with more than one root element drops them. The same applies to children the browser creates, for example new items in a `v-for` block. When the compiler cannot read the declared props (a props type imported from another file, or a props object built elsewhere), only `class`, `style`, `id`, `aria-*` and `data-*` fall through. A dynamic `:class` or `:style` on the component tag is patched onto the child's root when its value changes, keeping the child's own class and style, and the parent's scoped-style marker is put on the child's root (also when `inheritAttrs` is `false`) so the parent's scoped styles reach it. A live patch of the child's own `:class` or `:style` keeps the parent's class and style, and a `;` inside `url(...)` or quotes in a style value is kept in one piece.

### Fixed

- Server routes in `resux dev` and `resux start` now match a trailing slash (`/api/hello/`) and percent-encoded characters in a static segment (`/api/hel%6Co`), like the Nitro output does. A malformed escape in a param (`%E0%A4%A`) no longer crashes the request with a 500; the param keeps the text as typed.
- Server routes in `resux dev` and `resux start` are now ranked like Nitro ranks them: a static route (`/api/users/me`) wins over a `[param]` route (`/api/users/[id]`), and a `[param]` route wins over a `[...catch]` route. Before, they were ordered by path text, so `[id]` shadowed `me`.
- Server handlers, server middleware and server plugins can now import other project files by relative path or with the `@/` and `~/` aliases (for example `import { hello } from "../../lib/hello"`). Before, the build failed with "Module not found" because these files are copied into `.resux/server/` before bundling. The imported `.ts`, `.tsx`, `.js` and `.jsx` files are now compiled into `.resux/server/imported/`, the same way component scripts already did, and `export ... from` re-exports (barrel files) are followed too.
- Server route files with a method suffix, such as `server/api/hello.get.ts` (the name `create-resuxjs` generates), are now served at `/api/hello` for that method only. Before, `resux dev` and `resux start` served the file at the literal path `/api/hello.get` for every method, while the Nitro output served `/api/hello`, so the same file answered on different URLs. Discovery now strips `.get`, `.post`, `.put`, `.delete`, `.patch`, `.head`, `.options`, `.connect` and `.trace` like Nitro does, and a request with another method falls through (404). `resux dev`, `resux start` and the Nitro output now agree.
- A keyed component the server rendered inside a `v-for` block now keeps its state when the block first re-renders in the browser. Before, the server-rendered children were created again from their props, so a local ref inside them reset to its starting value, which showed up when the parent changed in response to an event. The server now wraps keyed children in a pair of comments that name their scope and key. The browser puts the same child (DOM and scope) back when the key, props and emits are unchanged. Children without a `:key`, children with slot content, and children whose props changed are created fresh as before, so unkeyed output is unchanged.

## [1.0.0] - 2026-11-27

First stable 1.0 release. It has the same code as `1.0.0-rc.2` and collects everything since `0.5.0`: the `resuxjs/theme` module, the `$fetch` and `useFetch` JSON bodies, and the Rolldown build fix. Install it with `npm install resuxjs` or `npm create resuxjs@latest`. Resux requires Node.js `>=22.19.0`. See the Current Limits page in the docs for the documented limits.

### Added

- `resuxjs/theme`: an opt-in dark and light mode module. It sets the mode before the first paint, so a reload does not flash. It supports a system default with a light fallback, a saved choice in `localStorage`, CSS variables per mode, per-mode `theme-color` meta tags, a forced mode per page with `forceTheme`, and `useTheme()` with `set`, `toggle` and `subscribe`. The mode is exposed as the `dark` class or a `data-theme` attribute, so it works with Tailwind v3 (`darkMode: "selector"`) and Tailwind v4 (`@custom-variant dark`). It adds nothing to the client bootstrap.

### Changed

- `$fetch` and `useFetch` now accept a plain object or array as `body`. It is sent as JSON, and `content-type: application/json` is added when you did not set a content type. Strings, `FormData`, `URLSearchParams`, `Blob` and other body types are passed through unchanged. `useFetch` also tells two calls to the same URL apart when their object bodies differ.
- A non-2xx `$fetch` response still throws `Fetch failed for <url>: <status>`, and the error now also has `status`, `statusMessage` and `data` (the response body, parsed as JSON when possible, otherwise text). The error stored for resume still carries only `name` and `message`.

### Fixed

- The built-in module entries `resuxjs/fonts`, `resuxjs/icons` and `resuxjs/i18n` are now marked side-effect free. With Rolldown 1.2.19, 1.3.0 and 1.3.4 (a fresh install resolves 1.3.4), a page that imported `googleFont` from `resuxjs/fonts` failed to build with a parse error.

## [1.0.0-rc.2] - 2026-11-27

Second release candidate for 1.0. Install it with `npm install resuxjs@next`; `latest` stays on 0.5.0 until 1.0.0.

### Added

### Fixed

## [1.0.0-rc.1] - 2026-11-27

First release candidate for 1.0. It adds one change on top of 0.5.0. Install it with `npm install resuxjs@next`; `latest` stays on 0.5.0 until 1.0.0.

### Changed

## [0.5.0] - 2026-11-27

First stable release of the 0.5 line. It collects everything from `0.5.0-beta.1` and `0.5.0-beta.2` (named and scoped slots, native DOM events on a component tag, client-created components inside `v-if` and `v-for`, a much smaller resume bootstrap) and adds the changes below. **Breaking: Node.js `>=22.19.0` is required.** Stay on 0.4.x if you need Node 20.

### Added

- Browser (Chromium) resumability tests run in CI (`npm run test:browser`). They cover server-rendered and client-created components, slots, emits, `:is` and native events, and they found the scoped-slot and name-clash bugs fixed below.
- `npm run bench` (`scripts/benchmark.mjs`): a reproducible page benchmark. It builds a small app from the packed framework, serves it with the production server and reports the median of several cold loads in headless Chromium: HTML bytes (raw and gzip), script bytes on load and after the first click, request count, DOMContentLoaded, load, and click-to-update time. See `BENCHMARKS.md` for what it measures and how to rerun it. It makes no comparison with other frameworks. The browser test setup moved to `scripts/browser-harness.mjs`, shared by the browser tests and the benchmark.

### Fixed

- A scoped slot outside any `v-if` or `v-for` (for example `<slot name="header" :count="n">`) did not update when the child re-rendered. A `<slot>` with bound props is now a block, so the child asks the parent for the slot content again. Plain slots with only static attributes are unchanged.
- A page, layout, app or error file named like an auto-discovered component (for example `pages/bt-panel.vue` and `components/BtPanel.vue`) made the server render recurse until Node ran out of memory. The build now stops with an error that names both files.
- A component inside a `v-if` or `v-for` that sits in another component's slot was missing from the page's component list, so any client re-render of that block turned it into an empty tag. The list now includes components found in slot content.
- A TypeScript type annotation in a handler (for example `$fetch<{ ... }>(...)`) was reported as a capture of non-resumable state and failed the build check. Type positions are now ignored.
- `useGlobalState` is documented and auto-imported, but generated component scripts did not define it, so any component that called it failed with "useGlobalState is not defined" (a 500 on the server).
- A change to a `useGlobalState` value only refreshed scopes that had already run a handler. A scope that read the key but never ran one (for example a layout's cart count) stayed stale. Those scopes are now resumed when the value changes.
- A page reached by client navigation was rendered by the server with default global state and ignored the client's current value (a cart page showed no items). It now starts from the client's state.
- With the static target, a failed async data call during prerender was baked into the HTML with no warning. The server now warns, naming the route, the key and the error. The build is not failed.

### Changed

- **Breaking: Node.js `>=22.19.0` is now required** (`engines` in `resuxjs` and `create-resuxjs`, the generated app's `package.json`, and CI). Two dependencies already needed it (`undici@^8` needs 22.19 and `rollup-plugin-visualizer@7` needs 22), so with npm `engine-strict` Node 20 installs of 0.4.0 failed with EBADENGINE. CI now tests on Node 22.19.0 and 24. Node 20 is no longer tested; stay on 0.4.x if you need it.
- `npm audit` reports 0 vulnerabilities (dependency updates, with the happy-dom test baseline raised to 21). `npm run lint` (ESLint 10) is part of `npm run quality`: 0 errors, 44 warnings tracked for cleanup.
- A component created in the browser (inside a `v-if` or `v-for` block) no longer restarts when its parent changes its props. The child keeps its state and DOM, gets the new props and re-renders in place. Limit: setup code that copied a prop into its own ref or computed keeps the old value.
- The client runtime source in `src/runtime/index.ts` (11.5k of its 20.9k lines) moved into nine files under `src/runtime/client-source/`, joined by `getClientRuntimeSource()`. The generated browser script is byte-identical, so there is no change for apps. `scripts/test-bundle.mjs` now checks the generated script, not only `dist/runtime/index.js`.

## [0.5.0-beta.2] - 2026-11-27

Second beta of the 0.5 line. It adds named and scoped slots, native DOM events on a component tag (`@click` on `<Child>`), and a much smaller resume bootstrap on pages without deferred targets. The size budget for the built package is raised to 1.80 MB. Pages that do not use slots or component-tag events keep the same payload; resume behavior is unchanged.

Known limit: text in a scoped slot that reads the parent's state updates on the child's next re-render. See the Current Limits page in the docs.

- **Smaller resume bootstrap on pages without deferred targets**: the trigger scheduling code for deferred enhancements and Vue islands (visible, idle, interaction and manual triggers, interaction replay) is now only emitted on pages that have such a target. A plain resumable page with a few event names went from 11.8 KiB raw (3.1 KiB gzip) to 4.3 KiB raw (1.4 KiB gzip) of critical-path JavaScript. Pages with deferred targets get the same bootstrap as before, and the worst-case budget (13.6 KiB of 14 KiB) is unchanged. Resume behavior is unchanged: event delegation, modifiers and the lazy runtime import are the same code. One difference: on a page with no deferred target at render time, `window.__RESUX_ACTIVATE_DEFERRED__` exists only after the runtime has loaded.

- **Native DOM events on a component tag**: `<Child @click="go" />` (and `@input`, `@keydown`, `@submit` and the other DOM events, with modifiers such as `.stop` and `.prevent`) now fall through to the child's root element and call the parent's handler, like Vue does for listeners the child does not declare as emits. It is plain resumable markup, so it works after resume, in `v-for` (with locals) and for components created in the browser. The child needs one plain element as its root; fragments, text roots and roots that are components, slots or `v-if`/`v-for` are skipped. If the root already handles the same event itself, the parent's listener is not added. Event names that are not DOM events (`@save`) stay component events. The size budget for the built package (`distRuntimeTotalBytes`) is raised from 1.70 MB to 1.80 MB: the package directory crossed the old cap; browser bytes are unchanged in the budget that matters (resume bootstrap stays 13.6 KiB).

- **Named and scoped slots**: `<template #header="{ title }">`, `v-slot:name` and `rx-slot:name` now work, on the server, in the browser and after resume. A component can use several named slots, and `<slot name="x" :prop="value">` passes props to the content. Fallback content inside `<slot>` renders when the slot is not provided. Slot params support a name or simple destructuring (no defaults, nesting, rest or dynamic `#[name]`; those are compile errors). The child's payload maps each provided slot to the parent, like component events do.
- **Fixed: `<slot />` inside `v-if` or `v-for` of a server-rendered component** lost its content on the first client re-render and showed an empty `<slot></slot>` with no error.
- Known limit: text in a scoped slot that reads the parent's state updates on the child's next re-render, not on the parent's own change. See the Current Limits page.

## [0.5.0-beta.1] - 2026-11-26

First beta of the 0.5 line. It makes components work everywhere in a template, in the browser and after resume, and delivers component events. Pages that do not use these features have an unchanged payload and runtime behavior.

Known limits: slots on browser-created components are the default slot only (named and scoped slots are not supported), `<component :is>` takes registered names as strings, and native DOM events on a component tag (`@click` on `<Child>`) are still ignored. See the Current Limits page in the docs.

### Fixed

- **Component events (`emit`)**: `defineEmits()` and `emit(...)` used to do nothing, so a parent's `@save` handler on a component tag never ran. An emitted event now calls the parent handler, in the browser and after resume. The server render keeps `emit` a no-op and writes the mapping from event name to parent handler (with any `v-for` locals, by value) into the page payload, so a resumed or browser-created child can reach its parent without the server running again. The handler gets all emitted arguments (an inline handler gets the first as `$event`). Events nobody listens to are ignored. Native DOM events on a component tag (`@click` on `<Child>`) and event modifiers on component events are still not supported. Pages without events on component tags have an unchanged payload.
- **`<component :is>`**: a dynamic `<component :is="name">` used to render nothing useful in the browser and failed on the server. The compiler now turns it into a re-renderable block, the server resolves the name to a registered or auto-discovered component and renders it, and the browser creates the new component whenever the name changes (a changed name creates a fresh instance, the same name keeps its state). Only string names of registered components are supported: an unknown name or a component object fails with a clear error on the server and logs a dev error in the browser. The payload lists the component names a page can switch between only for pages that use a dynamic `:is`; other pages are unchanged.
- **Components inside `v-if` / `v-for`**: the client-side block renderer used to emit an empty literal tag (for example `<badge></badge>`) for every component, so toggling a `v-if` or changing a `v-for` list silently removed the component. Blocks now create their components in the browser on demand. The component module is imported lazily, the instance gets a client-only scope (`c1`, `c2`, ...) so its events and state resume like server-rendered ones, and the scope is released when its nodes leave the page. Pages without components inside blocks are unchanged, and the payload only lists the component names a page can actually create. Slot content for client-created components is not rendered yet.
- **Slots on components inside `v-if` / `v-for`**: components created in the browser now render their default slot, the same way the server renderer does. All children of the component tag form one slot, evaluated in the parent scope. Named and scoped slots are not part of the server model and are not rendered either way. A client-created child restarts its state when its slot content changes.
- **State of components inside `v-for`**: components created in the browser inside a `v-for` block now keep their state when the block re-renders for an unrelated update or when the list is reordered. Children are matched by `:key`; without a key they are matched by position and a development warning is logged. A child whose props changed is created fresh. Pages without client-created components do no extra work.
- **Setup macros `defineExpose`, `defineSlots`, `defineOptions`, `defineModel`**: the documented macros were not available to compiled components, so a component using one failed with "is not defined" and the page answered 500. The compiled setup now receives them, on the server and in the browser. `defineExpose` and `defineOptions` do nothing, `defineSlots` returns an empty object and `defineModel` returns a ref seeded from the prop.
- **`defineEmits` in the browser**: components that call `defineEmits()` failed whenever their script ran in the browser (first event on a server-rendered component, or a client-created one), with "is not a function", and their handlers never ran. The browser setup context now provides `defineEmits`, a no-op like on the server. Delivering emitted events to parent handlers is a separate planned feature.

## [0.4.0] - 2026-11-26

First stable release of the 0.4 line. It includes everything from the 0.4.0 betas plus the fixes below. Each fix shipped as its own pull request with a regression test, and was verified against a real consumer app after merging.

### Client runtime parity with the server engine

- **Collections**: `Map`, `Set`, `WeakMap`, and `WeakSet` are instrumented in the client runtime like on the server (#147).
- **Refs and arrays**: client ref values are raw-normalized to match server ref identity (#148); array length writes notify truncated indices and iteration (#149).
- **Watchers and scheduler**: `watch` stop is honored for already-queued jobs and repeated stops (#150); the scheduler has a post-flush queue and a rejection guard (#151).
- **Readonly**: `readonly()` over a reactive proxy returns a true readonly view (#152) and `isReactive` agrees with the server through readonly views (#156).
- **i18n**: `t()` stringifies number and boolean messages (#153) and interpolation matches the server engine (#154).
- **Package cache key**: CSS is normalized and sorted in the client package cache key like on the server (#155).
- **Dev assertions**: client state and event locals are checked for JSON serializability in development (#158).

### Compiler, deploy, and tooling

- Backslashes are no longer treated as escapes in attribute values when normalizing `rx` directives (#159).
- Arrow function parameters that share a template ref name are no longer auto-unwrapped (#160).
- Deploy option lookup is scoped to the deploy block of the source config (#157).
- The build-time secret scan of public `runtimeConfig` now covers nested objects and arrays at any depth, with full paths in warnings; strict mode still throws (#161).
- Scaffolded templates ship `legacy-peer-deps` in `.npmrc` for templates that use vitest ^4 (#146).
- The CLI fallback version string now matches the package version.

### Known issues

- **Node 20 with `engine-strict`**: resuxjs runs on Node >=20.19. With npm's `engine-strict` enabled, installing it on Node 20 fails with EBADENGINE, because two dependencies require a newer Node: `undici@^8` (via `unifont@^1.0.3`, and also via `fontless@^1.3.2`) needs Node >=22.19, and `rollup-plugin-visualizer@7` (via `nitropack`) needs Node >=22. With default npm settings this is only a warning and everything works. Requiring Node >=22.19 is planned for a later minor release.
- **Components inside `v-if` / `v-for` after a client update**: in 0.4.0, when a `v-if` or `v-for` block re-renders in the browser, every component inside it is replaced by an empty literal tag, with no error. Server-rendered first paint is correct. Avoid components inside blocks that change on the client until the next release.

## [0.4.0-beta.8] - 2026-11-25

### Framework bug fixes and resumability improvements

- **Reactivity array identity and scheduler robustness**: fixed array identity-search semantics for empty arrays and sparse holes, and hardened the effect scheduler against rejected handlers.
- **Ref unwrapping and collection instrumentation**: `reactive()` now unwraps refs on property access (writing a plain value over a stored ref updates it in place; array indices keep Vue-style wrapped refs) and instruments `Map`, `Set`, `WeakMap`, and `WeakSet` with tracked `get`/`has`/`set`/`add`/`delete`/`clear`/`size` and iteration.
- **Head meta deduplication**: merging head entries (for example layout + page) dedupes `<meta>` tags by `charset`, `name`, `property`, and `http-equiv`, with the last entry winning while intentional repeated tags stay untouched.
- **Vercel Node runtime mapping**: Node versions are clamped for Vercel deployments (16/18/20 to 22.x, 23 to 24.x, ceiling 26.x) so deployments never target retired runtimes.
- **ClientEnhance HTML injection hardening**: `<ClientEnhance>` validates the `as` prop against a safe tag-name allowlist and escapes reserve-height/width/aspect-ratio values inside the style attribute, applied across the server sync, server async, and client renderers.
- **Head scripts, Nitro server plugins, and document hooks**: `head.script`/`noscript` entries render with full attribute support and deduplication; `server/plugins/**` bundle into Nitro output; the new `render:html` hook transforms the SSR document; critical meta tags (`charset`, `http-equiv`, `viewport`) emit first in `<head>`; resumable handlers allow browser globals with clearer DX errors; local builds generate ephemeral Halal signing secrets with a warning; the `minimal` scaffold template is trimmed to essentials.
- **Windows dev static assets and head style retention**: public/assets are served before user server middleware, Windows path-boundary resolution is normalized, dev responses get `no-cache` with ETag/304 revalidation plus `nosniff` and font MIME types, head styles dedupe by `id` with CSP nonce support, client hydration no longer strips SSR `<style>` elements without ids, and pre-existing `lang` attributes are preserved.
- **Template refs in resumable client handlers**: static and dynamic template refs compile to scoped `data-rx-ref` attributes, and client scopes lazily resolve live DOM elements (single elements, `v-for` arrays, dev warnings for missing elements) for resumable handlers and `onMounted` hooks.
- **camelCase transition boundaries**: `<Transition>` and `<TransitionGroup>` written in camelCase (the Vue-docs style) are recognized as transition boundaries instead of crashing SSR with `Unknown component`.

## [0.4.0-beta.7] - 2026-10-05

### Framework bug fixes, Nitro integration, and DX

- **Head script rendering (Bug 1)**: Added runtime rendering for `head.script` and `noscript` in `renderHead()` and client `applyHead()`, supporting `src`, `async`, `defer`, `nomodule`, `type`, `innerHTML`/`textContent`, `nonce`, CSP rules via `resux:security`, and deduplication by `key`, `id`, and `src`. Made `useHead({ script })` fully functional and enabled the fonts module lazy-load observer script.
- **Windows public asset serving & head style retention**: Serves static assets (`public/`, `assets/`) in dev mode before server middleware executes, protecting static assets from middleware that wraps `res.write`/`res.end` or mutates headers; normalizes filesystem boundary resolution on Windows with cross-case matching and drive-letter isolation; sets dev `Cache-Control: no-cache`, ETag revalidation (304), and `X-Content-Type-Options: nosniff`; sets `no-store` on 404/500 error documents; adds `font/woff2` and font MIME types; deduplicates head styles by `id`; attaches CSP nonces to styles and stylesheets; prevents client hydration from dropping SSR `<style>` elements; preserves pre-existing document `lang` attributes; and adds dev warnings for failed or non-CSS linked stylesheets.
- **Nitro server plugins bundling (Bug 2)**: Narrowed Nitro ignore configuration to top-level Resux folders and included `server/plugins/**` in Nitro scanning, ensuring server plugins using `defineNitroPlugin` are bundled into the server output.
- **HTML transformation hook (Bug 3)**: Added the `render:html` hook (`{ htmlAttrs, head, bodyPrepend, body, bodyAppend, bodyAttrs }`) so modules and server integrations can transform SSR document HTML safely.
- **Critical meta tag ordering (Bug 4)**: Ensured critical document-level `<meta>` tags (`charset`, `http-equiv`, `viewport`) are consistently emitted before links, stylesheets, and scripts in `<head>`.
- **Browser globals and capture DX (Bug 5)**: Allowlisted `window`, `document`, `navigator`, `localStorage`, `sessionStorage`, `location`, `history`, and `alert` in resumable handlers via exported `RESUMABLE_HANDLER_ALLOWED_GLOBALS`, with proof they are never serialized into state payloads. Improved capture validation errors with actionable suggestions and docs links.
- **Halal Core build signing (Bug 6)**: Generated ephemeral signing secrets with clear warnings during local builds when `RESUX_HALAL_REPORT_SIGNING_SECRET` is unset, only requiring configured secrets when authentication is explicitly enabled. Added `RESUX_HALAL_REPORT_SIGNING_SECRET` to `.env.example`. *Superseded in 1.8.5: a build without the secret now signs the report with an unauthenticated checksum instead. An ephemeral secret signed a report that no later process could ever verify, and `resux start` refused those builds at cold start.*
- **Minimal starter template cleanup (Bug 7)**: Streamlined the `minimal` scaffold template (`--template minimal`) to only include essential files (`app.vue`, `pages/index.vue`, `resux.config.ts`, `nitro.config.ts`) without demo plugins, middleware, islands, or example APIs.
- **Documentation and version alignment (Bug 8)**: Aligned version statements and updated documentation guides for head scripts, critical meta ordering, Nitro server plugins, resumable handler globals, and build signing secrets.

### Navigation, UI compatibility, and motion

- Improved client-side route transitions so navigation uses focused progress feedback without fading or blocking the whole application.
- Modernized framework form controls and switches while keeping resumable bindings, accessibility state, and native form behavior intact.
- Fixed fetched SVG icon rendering so root and nested presentation attributes are preserved accurately and exact attribute names such as `d` and `opacity` cannot collide with prefixed SVG attributes.
- Added resumable Vue-style `<Transition>` and `<TransitionGroup>` support with dynamic transition names, semantic group tags, keyed enter/leave overlap, reduced-motion handling, and correct multi-iteration CSS animation timing.
- Added Nuxt-compatible `<Teleport>` support with the standard `#teleports` target, reactive `to` and `disabled` props, direct-child target semantics, nested Teleport cleanup, and initialization of moved islands/media/events from their final DOM location.
- Added the exported `RxVerificationCode` / `ResuxVerificationCode` UI component for production verification-code and OTP flows.
- Expanded the font pipeline with provider-aware local and remote font APIs so applications can configure framework-managed fonts without app-specific loading workarounds.
- Fixed locale navigation so preserved layouts refresh correctly when switching locales instead of retaining stale locale-scoped layout state.
- Kept these fixes in Resux itself so consuming applications do not need local compatibility hacks.

### Validation

- Added compiler, SSR, resumability, transition, Teleport, SVG, and form-control regression coverage.
- Revalidated production quality gates plus Node.js 20.19/22, Windows/macOS portability, templates, and Node/static/Vercel/Netlify/Cloudflare deployment targets before publication.

## [0.4.0-beta.6] - 2026-10-01

### Fonts, icons, and initial rendering

- Fixed built-in Resux icons so SSR renders the real registry SVG instead of a placeholder triangle, preserving icon classes, view boxes, fills, strokes, and presentation attributes.
- Added missing Idea Store icon coverage and corrected SVG geometry metadata so framework icons match the source application more closely.
- Changed the Google Fonts default to a non-render-blocking preload strategy with no-script fallback, while automatically falling back to CSP-safe eager application when inline activation is not permitted.
- Added runtime rendering for head-level script and noscript entries used by framework modules.
- Added production critical-CSS inlining for small local stylesheets when `resux:performance` is enabled, while preserving restrictive CSP behavior, stylesheet order, and relative asset URL correctness.
- Kept large, external, relative-asset, development, and CSP-incompatible stylesheets linked instead of applying unsafe loading tricks.

### Validation

- Added regression coverage for SSR icon parity, SVG attributes and view boxes, font preload/no-script behavior, CSP fallback, relative CSS assets, stylesheet ordering, and production critical-CSS inlining.
- Revalidated the framework CI before publication and kept the Idea Store changes limited to consuming the published framework version.

## [0.4.0-beta.5] - 2026-09-30

### Vercel portability and rendering

- Fixed generated server imports that embedded build-machine absolute paths such as `/vercel/path0`; project modules now use relocation-safe relative module specifiers inside the packaged server output.
- Fixed URL-reserved characters in generated relative module specifiers and preserved custom Resux output directories.
- Fixed Vercel deployment packaging for app-level `assets/`, including nested image, video, SVG, JSON, and other static files.
- Fixed reactive values passed to `useHead` so refs/getters are resolved for `htmlAttrs`, `bodyAttrs`, metadata, links, and styles instead of rendering values such as `[object Object]`.
- Added typed reactive head input support so supported refs/getters no longer require unsafe TypeScript casts.
- Added regression coverage for Vercel static assets, relocated server imports, custom output directories, URL-reserved filenames, and reactive head attributes.

### Validation

- Reproduced the production Idea Store failures from Vercel logs before the fix: absolute `/vercel/path0/.resux/server/imported/...` imports, missing `/assets/*` responses, and `lang="[object Object]"`.
- Revalidated the framework production quality gates and deployment matrix, including the dedicated Vercel target.

## [0.4.0-beta.4] - 2026-09-29

### Serverless runtime packaging

- Fixed Vercel production functions that could return HTTP 500 with `Cannot find package 'vue' imported from .../resuxjs/dist/icons/index.js`.
- Fixed the equivalent Netlify packaging path so framework runtime dependencies are complete there as well.
- The serverless framework packager now detects whether the packaged Resux runtime actually imports Vue and, only when needed, copies Vue and its transitive runtime dependency tree into every function.
- Added regression coverage proving Vercel and Netlify package `vue` and transitive `@vue/shared` when the framework runtime imports Vue, without imposing Vue on minimal framework fixtures that do not require it.

### Validation

- Revalidated Production Quality Gates, Node.js 20.19 and 22, Windows and macOS portability, all template suites, and Node/static/Vercel/Netlify/Cloudflare deployment targets.

## [0.4.0-beta.3] - 2026-09-28

### Node.js 20.19 compatibility

- Restored the Node 20-compatible `tsdown@0.19.0` build toolchain after a dependency update caused source builds to require newer Node.js versions and fail while loading `unrun`.
- Repaired the npm lockfile nesting for `unrun`'s Rolldown `1.0.0-rc.17` optional PPC64 and S390X Linux bindings so frozen installs succeed with npm 10 on Node.js 20.19.
- Revalidated the supported Node.js 20.19 path with strict `npm ci`, framework build, and framework tests.

### Maintenance

- Includes the post-beta.2 dependency maintenance updates for Vite and Node.js type definitions.
- No intentional public API or Resux runtime feature changes are introduced by this prerelease; it focuses on supported-environment reliability.

## [0.4.0-beta.2] - 2026-09-25

### Release recovery

- Fixed the npm release workflow so packed tarballs are published from explicit local paths instead of being interpreted as GitHub shorthand.
- No framework runtime behavior changed from `0.4.0-beta.1`; this prerelease exists to complete the first npm public-beta publication safely.

## [0.4.0-beta.1] - 2026-09-25

### Public beta

This release marks the first Resux public-beta milestone. It is intended for evaluation, experimentation, and real-world testing ahead of the stable 1.0 line.

### Security and reliability

- Hardened remote image and video fetching against SSRF, unsafe redirects, URL credentials, oversized responses, and stalled upstream requests.
- Hardened generated-media and static-file path handling against traversal, prefix-boundary escapes, and symlink escapes.
- Added bounded route payload, prefetch, icon, and in-flight request behavior to reduce unbounded memory and concurrency growth.
- Added regression coverage for media-fetch security, path boundaries, cache limits, and related runtime behavior.

### Validation

The release candidate is covered by the repository CI matrix for:

- strict production quality and package checks;
- Node.js 20.19 and 22 compatibility;
- Windows and macOS portability;
- minimal, default, full, i18n, PWA, media, package-compatibility, and dashboard templates;
- Node, static, Netlify, Vercel, and Cloudflare deployment targets.

### Notes

- Resux remains pre-1.0 and public beta. Public APIs may evolve based on real-world feedback.
- Use the documentation and package exports as the source of truth for currently supported behavior.
