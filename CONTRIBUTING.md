# Contributing to Resux

Thanks for helping improve Resux.

If you are an AI agent, [AGENTS.md](AGENTS.md) states the rules that apply to you; this file explains the checks behind them.

## Before you start

For substantial changes, open an issue or discussion first so the intended behavior, public API, and compatibility impact can be agreed before implementation.

Security vulnerabilities must follow [SECURITY.md](SECURITY.md). Do not publish sensitive exploit details in a public issue.

## Development setup

Resux requires Node.js 22.19.0 or newer.

```sh
npm install
npm run build
npm test
```

## Required validation

Before opening a pull request, run the checks relevant to your change. For framework or release-critical changes, use the complete quality path:

```sh
npm run quality
npm run pack:check
```

When applicable, also run:

```sh
npm run test:templates
npm run verify:deploy-targets
```

GitHub Actions runs the authoritative cross-platform, compatibility, template, deployment, and packaging matrices.

### Which code a test actually imports

`vitest.config.ts` aliases some package entry points to `src`, so a test importing them runs the code you just edited:

- `resuxjs`, `resuxjs/create`, `resuxjs/halal`, `resuxjs/i18n`, `resuxjs/reactivity`, `resuxjs/runtime`, `resuxjs/compiler`

Any other entry point, `resuxjs/node` among them, is not aliased and resolves through the package to `dist`. Those tests run the last build, not your edits. Run `npm run build` before you trust a result on that path, and before you prove a test fails against the old behaviour: a mutation proof against stale `dist` passes for the wrong reason.

## Mutation checks

A mutation check asks whether the test suite would notice if a piece of code were wrong. Break the code on purpose, run the tests, and record what failed. Two different outcomes get confused when this is done carelessly, and only one of them is a finding:

- **no test can see it** — a test runs the mutated line and still passes. That is a coverage gap worth fixing.
- **no test ran it** — nothing in the suite reaches the mutated line, so the mutation is invisible for a reason that has nothing to do with coverage.

Always establish which one you have with a positive control on the same run, before writing the mutation up. Put a throw or a sentinel return at the top of the target function and confirm the test output changes. If it does not change, the suite never reaches that function on that path, and the mutation result says nothing.

Read the test count, not only the exit code. A control that breaks the file's syntax makes the run fail with no tests executed, which looks exactly like a control that fired. If the output does not say how many tests ran, the run proves nothing either way.

The failure mode is real and it is easy to miss. In `src/runtime/index.ts`, `resolveAspectRatioStyle` returns at its first line unless both `width` and `height` are present, so a mutation inside it is dead against a fixture that renders an image without them and live against one that passes both. Same function, same suite, two answers, and the only difference is which branch the fixture reaches. The width-less render is not a control either: it still produces a complete image tag, with the class and the placeholder style assembled further down the same path, so a plausible tag tells you nothing about which code produced it. Put the sentinel in the function itself and watch the output change.

A documented directive is checked by behaviour, never by grepping the compiler. `src/compiler/directives.ts` rewrites any `rx-` attribute prefix inside an opening tag to `v-`, so no directive name appears literally in the parser and a search for one proves nothing either way. `scripts/browser-branded-directives.mjs` carries the table: every directive the public guide documents, proved in a real build's server response and again in the browser after resume. A directive added to the guide without a row there is unchecked.

A browser test reads `dist`, because the app it drives is built from the packed package. A source change that has not been built is invisible to it, and a stale `dist` can make a fix look either present or absent. Run `npm run build` before any browser run and say which build you measured.

A suite result is only about the tree it ran on. Starting other work in the same checkout while the suite is running changes the files underneath it, and the result then describes a tree that never existed. Kill the run and start again rather than keeping a green that was measured across two branches.

Record three outcomes, never two:

- **caught** — name the exact test that fails.
- **redundant** — the mutation changes no observable output, and say what produces the behaviour instead. Prove the mutated line executed first.
- **hole** — a test runs the line, the mutation changes observable output, and nothing fails.

One mutation proves nothing: re-adding an import that the code no longer uses. The bundler elides it, the graph stays clean, and the suite passes exactly as it did before. If an import is part of what you changed, the mutation has to make the module resolve it and use it, or the result is a wrong green.

A test can also prove the outcome without pinning the mechanism, and the two look identical from a green suite. A guard that stops a write before it happens leaves no trace in the final state, so an assertion about the final state passes with the guard and without it. Check the mutation, not the assertion: if removing one of two guards changes nothing, one of them is unpinned, dead, or working in a window the fixture cannot reach, and all three are worth knowing before the next person moves it.

The same question applies to the numbers you measure with. A measurement that describes a tree other than the one you tested is the most expensive kind of green, because nothing fails and the result reads as evidence. Three of these landed in one afternoon: a `dist` left over from another branch, so a fix looked present or absent depending on which build the test read; a suite results file left over from an earlier run, which reads exactly like a pass; and a Halal manifest that no longer described the `dist` beside it, which silently weakened every built-output scan while the suite stayed green. Rebuild, clear, or verify the thing that describes the tree before trusting what it says.

Two shapes in your own code are worth refusing before a review does, because both mislead a reader rather than a test:

- **No bare `.sort()` on strings.** A bare sort reads as alphabetical and is not: it orders by code unit. When the order matters, name the comparator, `compareCodeUnits` in `src/core/text.ts`. When it does not, naming it still says which order you got.
- **No conditional whose branches are the same expression.** It reads as two cases and is one, and the next change to one branch silently changes both.

The generated browser runtime is measured before minification, so a comment or a verbose identifier in
the runtime text under `src/runtime/client-source/**` is runtime bytes: explain a rule where it is reviewed,
and keep the source comment to one line. A TypeScript comment above the `String.raw` line costs nothing;
only the text inside it is shipped. The comments that are inside it are 304 lines, 13,164 gzipped bytes:
stripping them takes `gzip -9` from 100,582 to 87,418, 13% of the compressed runtime.

## Pull requests

Keep pull requests focused and include:

- what changed and why;
- user-visible or compatibility impact;
- tests or regression coverage;
- documentation changes for public behavior;
- deployment or security implications when relevant.

Do not document behavior that is not implemented and tested.

## Public API changes

Source code, package exports, tests, and published documentation must agree. When changing a public API:

1. update the implementation;
2. update or add tests;
3. update the relevant documentation;
4. note user-visible changes in the changelog when release-relevant.

Resux follows Semantic Versioning, so breaking changes belong in major releases and should be deliberate and clearly documented.

## Coding principles

Prefer:

- explicit runtime and package boundaries;
- server-rendered useful HTML before client enhancement;
- bounded caches and concurrency;
- safe filesystem and network handling;
- focused dependencies;
- regression tests for fixed bugs;
- portable behavior across supported Node.js versions and operating systems.

## Commit and review quality

Use clear commit messages that describe the behavior being changed. Resolve review findings by verifying them against current code, adding regression coverage when practical, and avoiding unrelated refactors in the same fix.

## Releasing

A release is a merge, a tag, a GitHub release and a registry version. The order matters, and so does knowing which run actually publishes.

1. Merge the release pull request. On a stable version, the "Publish to npm" run that the push to `main` starts proves nothing: the only job a push runs is the prerelease bootstrap, and it exits as soon as it sees a version with no prerelease suffix, while validation and publishing are gated to the `release` event or to a dispatch whose target is not `dist-tag-only`. A green push run that published nothing is the normal shape, so read its job list rather than its tick.
2. Tag `vX.Y.Z` on the merge commit, and publish a GitHub release named after the tag whose body is that version's changelog section, taken from the merged `CHANGELOG.md` rather than retyped. The release event is what validates and publishes. A version with a prerelease suffix is the other path: there the push run bootstraps a draft release and dispatches the publish at the tag.
3. Wait for the new version to answer on the registry for both `resuxjs` and `create-resuxjs`, not for a workflow to turn green.
4. The `next` dist-tag moves with the release: the publish run's `dist-tag-next` job points it at the version just released, on the release event as well as on a dispatch, and refuses a move that would lower it. Nothing to do by hand. A release whose run stopped before that job is repaired by dispatching "Publish to npm" with `target: dist-tag-only` and `version: X.Y.Z`; the same guard decides whether the tag may move, so a re-run of an older version is refused rather than silently lowering it.
5. Verify from the registry, not from a green run: install both packages at the new version in a clean directory, run `resux check`, run a build, and start the built server. A version on the registry that cannot install and build is a failed release.
6. Check that the documentation site's version line moved. The hourly version-freshness workflow in the docs repository now compares the deployed page with the registry and rebuilds when they disagree; the publish workflow's own dispatch of that rebuild runs only when `DOCS_REBUILD_TOKEN` is set, and it warns instead of failing when it is not.
