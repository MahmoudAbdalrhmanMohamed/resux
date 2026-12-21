# AGENTS.md

Rules for any AI or human changing Resux. They are the owner's rules, not defaults: where this file and your own judgement disagree, this file wins.

## Performance and resumability decide

- Every trade-off is settled by performance and resumability. A change that is simpler or cleaner but costs the client more is not an improvement.
- Measure every change to the client runtime, the media chunk or the resume bootstrap: `npm run check:runtime-size`, `npm run test:perf`. Put the numbers in the pull request.
- Do not raise a budget in `runtime-size-budget.json` or `perf-budgets.json` to make a change pass. That is the owner's decision, with the measurement behind it.
- Read [docs/resume-first.md](docs/resume-first.md) before changing how a page boots.

## No hydration

- Pages resume. Only a Vue island hydrates. Do not add hydration to a normal component.
- Do not add a second component or runtime model beside the resumable one.
- A page with no client work requests no JavaScript. If your change makes one load a script, the change is wrong.

## Docs are part of the code

- Docs must match the code exactly. A documented behaviour that does not work is a defect, not a docs bug: fix the code or the page in the same change.
- Do not document behaviour that is not implemented and tested ([CONTRIBUTING.md](CONTRIBUTING.md#public-api-changes)).
- `README.md` ships in the npm package and the documentation site is the public reference. Both are public API.

## Halal Core

- Halal Core cannot be bypassed or softened. A scan that cannot read something says so; it never reports clean for content it did not inspect.
- Do not add a switch that turns a guard off silently, and do not turn a failure into a warning to get a build through ([docs/halal-runtime.md](docs/halal-runtime.md)).

## Tests and review

- Every fix ships with a test that fails without it. Prove the failure by reverting the fix, and name the test that caught it.
- Run the checks the change touches and read the diff before it merges. CI is the floor, never the review ([CONTRIBUTING.md](CONTRIBUTING.md#mutation-checks)).
- One merge at a time, on green CI.
- When you find a bug, search the repository for the same class before fixing the one instance.
- A test that reads `dist` says nothing about a source change you have not built. Run `npm run build` first.

## Modules

- A module is `defineResuxModule({ meta, defaults, setup })` from `resuxjs/kit`, listed in `modules` in `resux.config.ts`, and it acts through the kit helpers (`addComponent`, `addImports`, `addPlugin`, `addServerHandler`, ...), not through the compiler or the runtime.
- In an app, use the built-in module for the job (`resux:seo`, `resux:security`, `resux:performance`, `resuxjs/fonts`, `resuxjs/i18n`, `resuxjs/icons`, `resuxjs/theme`) instead of writing what it already does.

## Naming and structure

- One feature area per directory under `src/`, its public surface in that directory's `index.ts`, and its entry in `package.json` `exports`.
- A public entry point is one listed in `package.json` `exports`. Everything else is internal: mark it `@internal`, and remove it only in a major version.
- A new public export needs a page line and a test in the same change.
- UI components are `Rx*` with a `Resux*` alias; config helpers are `defineResux*`; a server route file is named for the URL it serves, with a method suffix when it serves one method (`contact.post.ts` serves `POST /api/contact`).
- Do not rename or move a public path in a minor release.

## What the owner decides

- What Resux means, its public API surface, a version number, a publish, an announcement: the owner's decision. Ask, and wait.
- Do not change documented behaviour the request did not ask about.

## When a rule blocks you

- Say which rule and stop. Do not work around it.
