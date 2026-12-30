# Halal Build and Runtime Guards

The build-time Halal Core scanner cannot see content that arrives later from APIs, CMS platforms, ad networks, or users. The runtime guard checks that content on the server before it is rendered.

It combines:

1. deterministic local rules for clear prohibited or harmful patterns;
2. an optional OpenAI-compatible LLM endpoint for contextual classification;
3. signed reviewed memory for exact content that a trusted reviewer has already checked.

The guard is an engineering policy mechanism. It does not issue fatwas or replace qualified Islamic review.

## Build-time scan scope

A passing result describes the content the scanner inspected. It does not say that excluded binaries, skipped paths or values that exist only at request time were checked.

### What the build checks

The source pass checks project text, including source and public text assets. It checks both the literal text and strings it can derive from supported constant expressions, without executing the application. A file the scan cannot read stops the build. When an analysis budget prevents it from checking a derived expression, it keeps what it could inspect and reports the unfinished analysis for review.

The built-output pass checks the bundled application. It reports counts for the paths or spans left out of keyword matching, such as source maps, generated hash segments, framework-owned literal runs and minifier-generated identifiers identified using bundle provenance. Set `halalAI.scanBuiltOutput: false` to skip this pass; the source pass still runs, and nothing in the shipped output is checked. Dependency-only client chunks still go through the domain check. With no readable source map, the project's own sources decide which names were written: a name that appears in neither the project sources nor the map is blanked before the keyword rules see it. A project source the walk cannot read is named as a review finding, and the map then decides alone. A map that exists and cannot be used is not the same as a map that is not there: over 400 inputs, over 32 MiB of input text, an input it names that cannot be read, or a file that is not a map leaves the bundle's identifiers alone and the bundle is scanned as it stands, because a discarded record must never let the scan see less than a record inside its caps would. The report names that map and what stopped it under its exclusions. A large app is the ordinary way to meet that cap: a bundle that names more modules than the record will read is scanned without identifier blanking, so the rules see more of it rather than less, and the signed report carries the row that says so. The caps are a bound on how much the build reads, not a judgement about the project.
### What counts as a match

A Latin keyword is a word. Every Latin pattern in every keyword rule matches only where the term does not sit inside a longer run of letters or digits: `casino` matches in `casino`, `casinos`, `/casino/royale`, `casino-nights` and `CASINO_API_KEY`, and not in `casinoRoyale`, `myCasino`, `casino2` or `_kExcSam9fQ`. Any separator ends a word - a space, punctuation, a slash, a hyphen, an underscore - and a letter or a digit does not; a trailing `s` is the same word.

The reason is that a name is not text anybody reads. A build of a real app was blocked on `cSam` inside a minified identifier in a third-party bundle the app ships, and a block cannot be waived by any flag, config or approval, so the only route the tool left was renaming the minifier's identifiers - getting past the guard, and again for every bundle the project ever ships. A term inside a longer run of letters or digits is not a hit at all, so a mangled name cannot turn one into a review finding or ask for a signed approval. A generated name can still carry a term as its own word - a `$`, `_` or `-` in the name ends it - and when the identifier record cannot prove the name was generated, the name is not blanked and that term still reaches the rules and can still ask for a signed approval. What a reader can see still blocks: prose, string literals, slugs, routes and env var names.

There is one rule set, so the source scan, the built-output pass, the runtime response scan and `readHalalBody` all match the same way, and a term is a hit in all of them or in none.

Two kinds of pattern are deliberately different. Arabic patterns stay bare: Arabic attaches its articles and prepositions to the word (`القمار` carries `قمار`), so a boundary would stop matching the ordinary written form, and a generated name never holds Arabic. The short stems - `riba`, `zina`, `betting`, `hitman` and `dumps` - keep a camelCase hump and a fixed list of glued compounds as word edges, because a three- or four-letter stem inside an ordinary word or a place name (Guariba, Palazzina, Bettingen, Whitman) would otherwise block builds: `RibaFinance`, `riba_loans`, `riba2`, `carddumps` and `onlinebetting` match, `ribaxyz` does not.

### What a pass does not cover

- The signed source report lists recorded exclusions under `scanSkips`, including ignored paths, non-text embedded `data:` URIs, a source map the built-output pass could not use, and an identifier walk that stopped at its file or character cap. A path can name a file that was partly checked; for example, the text around an embedded image is still scanned. The installed binary assets themselves are outside the keyword check.
- A dependency whose manifest the scan could not read is judged by its name alone, so a description or a keyword the rules refuse is not seen. The signed report records how many packages the project declares across all four manifest fields - `dependencies`, `devDependencies`, `optionalDependencies` and `peerDependencies` - and how many of their manifests the scan read (`dependencyMetadata: { declared, read }`), and the human-readable report says so in words when the two differ. A dependency is in that gap when it is not installed in this tree - an `optionalDependency` that does not install on this platform, a `devDependency` pruned from a production install, a `peerDependency` this build never installs, or a Yarn PnP install, which keeps its packages outside `node_modules` - or when its installed manifest could not be read, which the build log names. All four fields reach the dependency rules, so a package declared only as an optional or a peer dependency is judged like any other: an optional dependency does install on the platforms it supports and can ship from one of them, and a peer dependency is a package the consumer would install. `declaredDependencies` records the field each package came from and whether this tree installs it, so a package that matches a rule but never installs here - `fsevents` on Linux - is a finding a person can see and waive rather than one they discover by reading a `package.json`.
- The sample's translation list comes from the catalogs the project's own `i18n.messages` names - at the top level or on the `resuxjs/i18n` module entry, where the module entry's map wins over the top-level one, as the i18n module resolves them - and it says which source it used: the config, or a fallback walk of `i18n/` and `locales/` when the config names no message sources. A fallback sample may not match the catalogs the app actually loads, so a reviewer should confirm it against the config. A catalog the scan could not read is listed with the reason, and that entry is a statement in the report, not a gate: the content scan still reads those files as text, and the sample is for the human reviewer, not a verdict.
- The report records those catalogs, and the review evidence hash covers the report, so an approval signed before a change to the scan stops verifying. That is intended: a changed scan is not the scan the reviewer approved, and the approval has to be given again against the report that now exists.
- The human review request carries a redacted sample for context, not a scan result or an approval. It has no status, it says in the file that nothing in it can allow or block a build, and it names what it left out: the characters past the first 100 of each file, the translations past the first 50, the paths the content scan skipped with the reason for each, the data files the project owner allowed, and the kinds of file it never contains. The optional build-time model second opinion can ask for review on an existing warning, but cannot clear it. If the excerpts exceed its budget, it reports that the opinion could not be completed.
- The build cannot inspect content that only exists at request time. See [Automatic response scanning](#automatic-response-scanning) below for its separate coverage and limits.

For false positives in data-only files, see the [documented owner review and data-file mechanism](https://resux-docs.vercel.app/guide/halal-core). Changing the report does not fix a finding and invalidates its signature.

## Automatic response scanning

The server scans its own responses at request time with the same keyword rules the build uses. No setup is required; it is on by default.

- Rendered HTML pages and server-handler results (strings and JSON objects) are checked before they are sent.
- A response that matches a blocked or review-required pattern is withheld: the client receives status 451 and a safe body that never echoes the flagged content, and the server logs the route and matched categories.
- A response with a warning is served and logged.
- Verdicts are cached by content hash (up to 1000 unique bodies), so a repeated response is essentially free. The first scan of a unique body costs on the order of 1-3 ms per KB.
- A body longer than 500,000 characters cannot be fully inspected within a bounded time and is refused. This fail-closed default keeps uninspected content from passing.

```ts
export default {
  halalAI: {
    runtimeScan: true,              // the only accepted value; false is refused at config load
    runtimeScanMaxCharacters: 500000, // default; bodies beyond this are refused
  },
};
```

The runtime scan cannot be turned off: `halalAI.runtimeScan: false` is refused when the policy loads. `runtimeScanMaxCharacters` is the only lever, and raising it makes the scan read more of a body, not less.

Response scanning is the deterministic keyword layer only. The AI classification described below is not applied to responses yet, and handler results returned as a raw `Response` object are not scanned in this version.

## Request bodies

Two opt-in ways to check incoming bodies with the same keyword rules before a handler uses them.

A whole route can opt in through its route rule. The server reads the body first, withholds flagged content with status 451, and the handler's `readBody(event)` works unchanged:

```ts
export default {
  routeRules: {
    "/api/feedback": { halalScanBody: true },
  },
};
```

A handler can also check its own body with `readHalalBody`, the halal-checked twin of `readBody`:

```ts
import { readHalalBody } from "resuxjs/halal";

export default defineEventHandler(async (event) => {
  // The app root is required: the scan blanks the build's own absolute paths out of the body before the rules read it,
  // and only the server knows which directory it runs from.
  const body = await readHalalBody(event, { appRoot: process.cwd() }); // throws a 451 error when flagged
  return { ok: true };
});
```

In both cases the refusal never echoes the flagged text, and the route and matched categories are logged on the server.

## Dynamic pages

```ts
import { createHalalRuntimeGuard } from "resuxjs/halal";

const halal = createHalalRuntimeGuard({
  ai: {
    endpoint: process.env.RESUX_AI_ENDPOINT,
    apiKey: process.env.RESUX_AI_API_KEY,
    requireForDynamicContent: true,
  },
});

const pageData = await loadPageFromCms();
const decision = await halal.checkDynamicPage({
  route: "/offers/today",
  title: pageData.title,
  payload: pageData,
});

if (!decision.allowed) {
  throw new Error(`Dynamic page rejected: ${decision.reasons.join("; ")}`);
}

return pageData;
```

## Ads

Ads require AI verification by default. If the AI endpoint is unavailable and there is no valid signed review, the ad receives `review_required` and must not be rendered.

```ts
const result = await halal.filterAds(await adNetwork.getAds());

// Render only this list.
return result.allowed;
```

To use local rules without requiring an LLM for every ad, set `requireForAds: false`. This is less strict and should only be used when the ad source is already controlled.

## Reviewed learning memory

The guard does not train itself from untrusted traffic. That would allow users or ad providers to poison the policy. Instead, a reviewer can sign an exact decision:

```ts
import { createSignedHalalRuntimeDecision } from "resuxjs/halal";

const signedDecision = createSignedHalalRuntimeDecision(ad, {
  status: "allowed",
  reason: "Advertiser and destination were manually verified.",
  reviewerId: "reviewer-01",
}, process.env.RESUX_HALAL_REVIEW_SECRET);
```

Pass signed decisions to the guard:

```ts
const halal = createHalalRuntimeGuard({
  reviewSecret: process.env.RESUX_HALAL_REVIEW_SECRET,
  reviewedDecisions: approvedRuntimeDecisions,
  ai: { enabled: true },
});
```

A signed `allowed` decision applies only to the exact reviewed content fingerprint. It cannot override a current local `blocked` or `review_required` result.

## Recommended server flow

1. Fetch dynamic content or ads on the server.
2. Call `checkDynamicPage`, `checkAd`, `check`, or `filterAds`.
3. Render only when `decision.allowed` is `true`.
4. Store rejected decisions for human review.
5. Add only signed reviewer decisions to `reviewedDecisions`.

Keep `RESUX_AI_API_KEY` and `RESUX_HALAL_REVIEW_SECRET` server-side. The review secret must contain at least 32 characters.

## Build-time model second opinion (optional)

The build scanner is keyword based, so some hits are ambiguous: a news story about a casino, a perfume called "Baccarat". A project can ask a model for a second opinion on those hits. It is off by default.

```ts
// resux.config.ts
export default defineResuxConfig({
  halalAI: {
    secondOpinion: { enabled: true, model: "your-model" },
  },
});
```

It uses `RESUX_AI_ENDPOINT` and `RESUX_AI_API_KEY` (the endpoint must be HTTPS, or localhost). `RESUX_HALAL_SECOND_OPINION=true` turns it on from the environment.

What it can and cannot do:

- It runs only on a result that is a `warning`. It never runs on `allowed`, `review_required` or `blocked`.
- It can only move a `warning` to `review_required`. It cannot allow anything, cannot lower a status, and cannot unblock a blocked project. A confident `benign` answer leaves the warning as it was.
- It fails closed. A missing endpoint or key, a timeout, a network or HTTP error, invalid JSON, a wrong schema or a confidence below the floor all become `review_required`. The confidence floor is 0.8; `secondOpinion.minConfidence` can only raise it.
- The scanned text is treated as untrusted data. The prompt is fixed, the model gets no tools, and the answer must be one JSON object with a verdict (`benign`, `violation` or `unsure`) and a confidence. Nothing the model writes is copied into the report.
- Only the matched snippet and about 200 characters around it are sent, after the existing redaction of emails, tokens and keys.
- The report records the model id, the prompt hash and the verdict, and they are covered by the report signature. Answers are cached by content hash in the output directory; failures are not cached.

A model can be wrong, and it can be talked at by the text it reads. That is why it can only add a human review and never remove a check.

## Deploying a scanned build

`resux deploy` refuses a build whose Halal report is not authenticated, and that is on purpose: `start` and `preview` are local servers, where a warning is read by the person who ran the build, while `deploy` writes the files a production deployment uses, where a warning is clicked past. A build made without `RESUX_HALAL_REPORT_SIGNING_SECRET` writes a plain checksum that anyone who edits the report can recompute, so it cannot prove the deployment serves the build that was scanned. To deploy, build with the secret set and run `resux deploy` with the same value in the environment; the rejection names that remedy and the rule that asked for it.

## What the build scanner reads

The build scanner reads project text files, including `public/` and `assets/`. It skips `node_modules`, `.git`, `.github`, `.output`, `.nitro`, `.resux` and `package-lock.json` everywhere. Outside the folders the build bundles, it also skips folders named `dist` or `build`, the build directory the project declares (`buildDir` in `resux.config.ts` or `nitro.config.ts`), and anything in `.gitignore`. Inside `pages`, `components`, `layouts`, `server`, `plugins`, `middleware`, `islands`, `composables`, `utils` and `shared` it applies neither `.gitignore` nor those two folder names, because the build bundles those files; the output folders and `node_modules` stay skipped there.

- File types: every text file is read, whatever its extension, including extensionless files. Binary is decided by content (magic numbers and NUL bytes), not by name, so images, fonts, archives and videos are not read, while a text file behind an unusual extension still is. `package-lock.json` stays skipped.
- Large files are read in full, in 100 KB chunks that overlap a little. Every byte of a file is scanned. A file over 100 MB stops the scan with an error and the build fails, so nothing is skipped silently.
- Embedded base64 is judged by what it is. A text data URI (HTML, JSON, XML, SVG, JavaScript) or a long readable base64 run is decoded and scanned. A binary one (an image, a font) is left out, so random letters inside it cannot trigger a rule.
- Code that builds or runs text the scanner cannot compute is flagged for review instead of being skipped silently: `eval`, `new Function`, `import()` of a data URL, and `atob`, `String.fromCharCode` or `Buffer.from(..., "base64")` on values that only exist at run time. Literal-only versions are decoded and scanned, not flagged. A flagged project needs a signed `review-approval.json` to build, the same as any review-required rule hit.

Still not covered, and not claimed: strings that only exist at run time (the code constructs that build them are flagged for review, but the values themselves cannot be checked), content fetched from another server, text inside images, and paraphrases a keyword rule cannot see. Use the runtime guard for dynamic content.
