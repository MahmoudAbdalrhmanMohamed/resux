# Benchmarks

`npm run bench` measures one small Resux page and prints the result. Anyone can rerun it.

```bash
npm run build
npm install --no-save playwright-core   # once, if it is not installed
CHROME_BIN=/path/to/chrome npm run bench
```

What it does: it packs the framework, scaffolds the `minimal` template, adds one page (a counter button and a 200-item `v-for` list), builds it, starts the production server and loads the page in headless Chromium. One warm-up load is not counted, then it takes the median of 9 cold loads (`BENCH_RUNS` changes the count, `--json` prints raw JSON).

| Metric | Meaning |
| --- | --- |
| `htmlBytes`, `htmlGzip` | Size of the HTML document, raw and gzip |
| `jsBytesOnLoad`, `jsGzipOnLoad` | Script files fetched before any interaction (inline scripts are part of the HTML) |
| `jsBytesAfterFirstClick`, `jsGzipAfterFirstClick` | Script files fetched once the first click has resumed the page |
| `requestsOnLoad` | Network requests during the first load |
| `domContentLoadedMs`, `loadMs` | Navigation timing |
| `firstClickToUpdateMs` | From the click to the first DOM change, including loading and resuming the client code |

Limits: the numbers depend on the machine, so compare runs on the same machine, Node and Chromium. The page is small on purpose and runs on localhost with no network delay. The benchmark makes no comparison with other frameworks, and none should be claimed from it.

One run on the development sandbox (Node 22, Chromium 159, 9 loads): HTML 30.7 KB (5.5 KB gzip), no script files on load, 199.5 KB (58.6 KB gzip) of script after the first click, DOMContentLoaded 40 ms, first click to update 20 ms. Treat these as an example of the output, not as a promise.

## Island ruler

Island ruler, restated 26 Dec. What it measures: the client payload of the app a stranger gets - the default template scaffolded and built with no config changes - plus the two artifacts named below. How to take it: build that app at the commit under test with the same command every time (npm run build in the scaffolded project), then count every file under .resux/client and add up their sizes (find .resux/client -type f | wc -l, find .resux/client -type f -printf '%s\n' | awk '{s+=$1} END {print s}'). Not du -sb: it counts directory inodes as well as files, 4,096 bytes each here, so the same build reads 45,056 bytes larger through it for this app's eleven directories while the file count beside it stays the same - the two halves of a reading would then disagree with nothing to say which moved. Then record by name the runtime chunk (runtime-client.*.mjs), the island component chunk (CounterIsland) and the framework shim. Report the capped inline bootstrap block separately at 14,574; the other inline block on the page is not stable across runs and is not a measure. Rules: a reading is comparable only to one taken with this same recipe on the same scaffold, and a reading whose file count differs is a different app, not a different build - it must say which files appeared or disappeared before any byte is compared. The previous record (28 files / 324,141 B / runtime chunk 186,539 / CounterIsland 68,439 / shim 1,298) was taken without a written recipe. Re-measured on 26 Dec 2026 it turns out to be a file-sum reading of this same app - 324,159 bytes here, 18 above it - so the number was never unreproducible, only recorded without the command that produced it. It stays retired as a baseline for that reason rather than because it was wrong, and the reading itself is consistent with the one below. The first reading taken under this recipe on main becomes the baseline, and the retired numbers are recorded beside it with the date and this note.

Both readings in the baseline pair below were taken on one machine under this recipe.

| Commit | Date | Scaffolded app | `.resux/client` files | `.resux/client` apparent bytes | Runtime chunk | CounterIsland chunk | Framework shim | Capped inline bootstrap |
| --- | --- | --- | ---: | ---: | --- | --- | --- | ---: |
| `8eb6847412c06ded06039b7715628aeb7e9f44b6` | 26 Dec 2026 | Default template, `island-ruler` | 28 | 371,058 B | `chunks/runtime-client-jKU9ywZK.mjs`, 187,920 B | `runtime/vue-islands/CounterIsland.BJvXP4zS.mjs`, 68,670 B | `runtime/runtime-client.7815c720f0.mjs`, 1,298 B | 14,574 B |
| `3bf44f192975701912f82cff59286c33205d0062` | 26 Dec 2026 | Default template, `island-ruler` | 28 | 371,058 B | `chunks/runtime-client-jKU9ywZK.mjs`, 187,920 B | `runtime/vue-islands/CounterIsland.BJvXP4zS.mjs`, 68,670 B | `runtime/runtime-client.7815c720f0.mjs`, 1,298 B | 14,574 B |

Both rows above carry a size taken with `du -sb`, the command this section named before 26 Dec 2026, and that command counts directories: the app as built here has eleven under `.resux/client`, 45,056 bytes, so 371,058 is 326,002 of file bytes. Re-measured with the file-sum command on 26 Dec 2026, the same app at both commits reads 28 files and 324,159 file bytes (`du -sb` 369,215), 1,843 below the recorded figure and from a build on another machine. Compare file sums from here on; the `du` figures stay so the change of command is visible rather than silent.
