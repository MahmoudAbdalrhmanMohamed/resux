// Browser-level checks for the behaviour that only exists in a real browser: the media player's stylesheet, the
// player decoding, and the loading indicator during a real client transition. Builds a real app from the packed
// framework and drives it in Chromium, the same way scripts/test-browser.mjs does.
//
// Each check names one observable that a broken build gets wrong, and each one was run against a build where that
// behaviour was absent before it was allowed to guard a build where it works; the failing-first proof for each check
// is recorded in the pull request that added it. A check that passes on both the working and the broken build is
// worse than no check, because it advertises coverage that does not exist, so nothing here asserts "the page
// rendered".
//
// Needs `playwright-core` (installed with --no-save in CI) and a Chrome or Chromium binary (CHROME_BIN, or
// google-chrome-stable / chromium on PATH). `--only <text>` runs the checks whose name contains that text.
import path from "node:path";
import { componentFixtureFiles } from "./browser-fixtures.mjs";
import { startBrowserApp } from "./browser-harness.mjs";
import { progressAnnouncementFailure } from "./indicator-progress.mjs";

const only = process.argv.indexOf("--only");
const filter = only === -1 ? "" : (process.argv[only + 1] ?? "");
const clip = path.join(process.cwd(), "tests", "fixtures", "media", "clip.mp4");
// The same clip at 640x360, so a quality switch is visible in the element itself and not only in its attributes.
const clip720 = path.join(process.cwd(), "tests", "fixtures", "media", "clip-720.mp4");
const shellSelector = '[data-rx-video-shell="true"]';
const videoStyleSelector = 'style[data-rx-video-css="true"]';

let app;

async function main() {
  let failed = 0;
  let ran = 0;

  try {
    app = await startBrowserApp(componentFixtureFiles, "bc-plain", {
      assets: {
        "public/fixtures/clip.mp4": clip,
        "public/fixtures/clip-720.mp4": clip720,
      },
    });
    for (const entry of checks()) {
      if (filter && !entry.name.includes(filter)) continue;
      ran += 1;
      const page = await app.browser.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      page.on("console", (message) => {
        const url = message.location().url ?? "";
        if (message.type() === "error" && !url.includes("favicon")) errors.push(`${message.text()} (${url})`);
      });
      try {
        await entry.run(page);
        if (errors.length) throw new Error(`browser errors: ${errors.join(" | ")}`);
        console.log(`[components] ok      ${entry.name}`);
      } catch (error) {
        failed += 1;
        console.error(`[components] failed  ${entry.name}: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        await page.close();
      }
    }
  } catch (error) {
    failed += 1;
    console.error(`[components] failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  } finally {
    await app?.close(failed > 0);
  }

  if (!ran) {
    console.error(`[components] no check matched "${filter}"`);
    process.exitCode = 1;
  } else if (failed) {
    process.exitCode = 1;
  } else {
    console.log(`\nAll ${ran} component browser checks passed.`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function url(route) {
  return `http://127.0.0.1:${app.port}${route}`;
}

const sleep = (page, ms) => page.waitForTimeout(ms);

/** Waits for one observable, and fails naming it: a bare waitForFunction timeout says nothing about what it wanted. */
async function step(label, action) {
  try {
    return await action();
  } catch (error) {
    const detail = error instanceof Error ? (error.message.split("\n")[0] ?? String(error)) : String(error);
    throw new Error(`${label}: ${detail}`);
  }
}

/**
 * Follows a link the way a visitor does, and proves the navigation stayed on the client. A page ships no runtime
 * until it is needed, so the first click is what loads it; the second follows the link through the router. A full
 * page load would replace the document, so the marker set before the click is what tells the two apart, and every
 * check that claims something about a client navigation rests on it.
 */
async function clientNavigation(page, selector) {
  await page.click("#warm");
  await step("the client runtime loads after the first interaction", () =>
    page.waitForFunction(() => globalThis.__RESUX_INSTALLED__ === true, null, { timeout: 15_000 }));
  const documentId = await page.evaluate(() => {
    globalThis.__rxDocumentId = Math.random().toString(36).slice(2);
    return globalThis.__rxDocumentId;
  });
  await page.click(selector);
  const after = await page.evaluate(() => globalThis.__rxDocumentId ?? null);
  assert(after === documentId, `following ${selector} reloaded the document instead of navigating on the client`);
}

/**
 * Opens a route that renders an island and does not return until the island's own module has arrived.
 *
 * The markup is server-rendered, so the button a check wants to press is on the page before any of the island's
 * JavaScript has run: the island fetches its module when it becomes visible, and its handlers exist only after that
 * module has executed. Waiting for the markup alone therefore races the fetch, and it lost that race on CI - the
 * popover check pressed Enter on a server-rendered button whose click handler did not exist yet, so the body never
 * appeared and the check read as a slow component. The module's own response is the readiness signal that cannot be
 * a proxy: nothing below it can be true before it arrives. The wait is armed before the navigation, because a fast
 * response can land before goto resolves.
 */
async function openIsland(page, route, island) {
  const arrival = page.waitForResponse(
    (response) => response.url().includes(`/__resux/runtime/vue-islands/${island}.`),
    { timeout: 20_000 },
  );
  await page.goto(url(route));
  await arrival;
  await waitForRuntime(page);
}

/**
 * Waits until the client runtime has installed on this page. Nothing a page's own script does can happen before it,
 * so it is the readiness signal for the first interaction on any page, island or not - and a page that ships no
 * JavaScript installs it on the first pointer interaction.
 */
async function waitForRuntime(page) {
  await page.waitForFunction(() => globalThis.__RESUX_INSTALLED__ === true, null, { timeout: 20_000 });
}


/**
 * Opens the player page and waits until its element has data, which is what every control check needs first: a
 * control driven before the element has metadata acts on a video that cannot do anything yet.
 */
async function openPlayer(page) {
  await page.goto(url("/bc-video"));
  await page.waitForSelector(`${shellSelector} video`);
  await step("the video loads metadata", () =>
    page.waitForFunction((selector) => document.querySelector(`${selector} video`)?.readyState >= 1, shellSelector, { timeout: 10_000 }));
}

/** Reads the player's state as the browser sees it, not as the markup claims it. */
const readPlayer = (page) =>
  page.evaluate((selectors) => {
    const shell = document.querySelector(selectors.shell);
    const stage = shell ? shell.querySelector("[data-rx-video-stage]") : null;
    const video = shell ? shell.querySelector("video") : null;
    const style = video ? getComputedStyle(video) : null;
    return {
      shells: document.querySelectorAll(selectors.shell).length,
      videoStyles: document.querySelectorAll(selectors.style).length,
      videoRules: [...document.querySelectorAll("style")].filter((element) =>
        (element.textContent ?? "").includes(selectors.shell)).length,
      // Two properties only the player's own stylesheet sets: the stage's overflow and the video's background. The
      // shell's position, display and isolation do not count, because the renderer writes all three inline on the
      // shell, so a build whose stylesheet never arrived still computes them.
      stageOverflow: stage ? getComputedStyle(stage).overflow : null,
      background: style ? style.backgroundColor : null,
      readyState: video ? video.readyState : -1,
      videoWidth: video ? video.videoWidth : 0,
    };
  }, { shell: shellSelector, style: videoStyleSelector });

/** Opens the player page and waits until the media has data: every check that moves the playhead needs that first. */
async function openPlayablePlayer(page) {
  await page.goto(url("/bc-video"));
  await page.waitForSelector(`${shellSelector} video`);
  await step("the video has data to seek in", () =>
    page.waitForFunction((selector) => document.querySelector(`${selector} video`)?.readyState >= 2, shellSelector, { timeout: 10_000 }));
}

/** Drags the seek control to a percentage of the duration, the way a visitor moves the playhead. */
async function seekTo(page, percent) {
  await page.evaluate(({ selector, value }) => {
    const input = document.querySelector(selector)?.querySelector("[data-rx-video-seek]");
    if (!input) throw new Error("the player renders no seek control");
    input.value = String(value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, { selector: shellSelector, value: percent });
  await sleep(page, 250);
}

/** The playhead in seconds, read from the element rather than from the label the player paints beside it. */
const playhead = (page) => page.evaluate((selector) => document.querySelector(`${selector} video`).currentTime, shellSelector);

/** Waits for the playhead to reach one end of the clip, which is what skipping past it leaves behind. */
async function waitForPlayheadAt(page, bound) {
  await page.waitForFunction(({ selector, at }) => {
    const video = document.querySelector(`${selector} video`);
    if (!video) return false;
    return at === "end" ? Math.abs(video.currentTime - video.duration) < 0.15 : video.currentTime < 0.15;
  }, { selector: shellSelector, at: bound }, { timeout: 5000 });
}

/** Reads the loading mark, and the bar that is actually drawing, from the attribute and the pseudo-element. */
const readLoading = (page) =>
  page.evaluate(() => {
    const root = document.getElementById("__resux");
    const element = document.querySelector("[data-rx-loading-indicator]");
    const drawn = root ? getComputedStyle(root, "::before") : null;
    return {
      mark: root ? root.getAttribute("data-route-transition") : null,
      busy: root ? root.getAttribute("aria-busy") : null,
      builtInContent: drawn ? drawn.content : null,
      builtInHeight: drawn ? drawn.height : null,
      elements: document.querySelectorAll("[data-rx-loading-indicator]").length,
      adopted: document.documentElement.hasAttribute("data-rx-loading-element"),
      hidden: element ? element.hidden : null,
      state: element ? element.dataset.state : null,
      progress: element ? Number.parseFloat(element.style.getPropertyValue("--resux-progress")) : null,
      slowState: document.querySelector("#slow-state")?.textContent?.trim() ?? null,
    };
  });

function checks() {
  return [
    {
      // The player's rules are 6.5 KB on every page that renders no video, and they left the shared style block in
      // 1.8.2. A page that renders no player must carry none of them, in a style element or in a stylesheet the
      // document adopted.
      name: "a page that renders no video carries none of the player's rules",
      run: async (page) => {
        await page.goto(url("/bc-plain"));
        await page.waitForSelector("#title");
        const state = await readPlayer(page);
        assert(state.shells === 0, `the page carries ${state.shells} video shell(s)`);
        assert(state.videoRules === 0, `${state.videoRules} style element(s) carry the player's shell rule`);
        assert(state.videoStyles === 0, `the page carries ${state.videoStyles} ${videoStyleSelector} element(s)`);
        const rules = await page.evaluate(() => {
          const texts = [];
          for (const sheet of document.styleSheets) {
            let cssRules;
            try {
              cssRules = [...sheet.cssRules];
            } catch {
              continue;
            }
            for (const rule of cssRules) texts.push(rule.cssText);
          }
          return texts.filter((text) => text.includes('[data-rx-video-shell="true"]')).length;
        });
        assert(rules === 0, `${rules} rule(s) in the document's stylesheets match the player's shell selector`);
      },
    },
    {
      // A page that does render the player carries its rules in their own style element, once, and those rules are
      // what lays the video out: the stage clips its contents and the video paints the stage's background, neither
      // of which any inline style or browser default provides.
      name: "a page that renders a video carries the player's rules once, and they apply to what it renders",
      run: async (page) => {
        await page.goto(url("/bc-video"));
        await page.waitForSelector(`${shellSelector} video`);
        await sleep(page, 300);
        const state = await readPlayer(page);
        assert(state.shells === 1, `the page carries ${state.shells} video shells`);
        assert(state.videoStyles === 1, `the page carries ${state.videoStyles} ${videoStyleSelector} element(s), expected 1`);
        assert(state.videoRules === 1, `${state.videoRules} style element(s) carry the player's shell rule, expected 1`);
        assert(state.stageOverflow === "hidden", `the player's stage computes overflow:${state.stageOverflow}, so the stage rule did not apply`);
        assert(
          state.background === "rgb(2, 6, 23)",
          `the player's video computes background-color:${state.background}, so the stage rule did not apply`,
        );
      },
    },
    {
      // The player is a component, not a stylesheet: the element it renders has to reach its source and decode. This
      // is the check the 1.8.2 stylesheet split had to leave alone, and the one a broken source path fails.
      name: "the player's video decodes, and plays",
      run: async (page) => {
        await page.goto(url("/bc-video"));
        await page.waitForSelector(`${shellSelector} video`);
        // Metadata first, and on its own: a player with no usable source never fires loadedmetadata, and a play()
        // attempt on it can stay pending forever, so the two are separate observations with their own bounds.
        const decoded = await page.evaluate(async (selectors) => {
          const video = document.querySelector(`${selectors.shell} video`);
          if (!video) return { error: "no video element inside the shell" };
          if (video.readyState < 1) {
            await new Promise((resolve) => {
              video.addEventListener("loadedmetadata", resolve, { once: true });
              setTimeout(resolve, 4000);
            });
          }
          return {
            readyState: video.readyState,
            videoWidth: video.videoWidth,
            source: video.currentSrc || video.getAttribute("src") || "",
          };
        }, { shell: shellSelector });
        assert(!decoded.error, decoded.error);
        assert(decoded.readyState >= 1, `the player's video never loaded metadata (readyState ${decoded.readyState}, source "${decoded.source}")`);
        // videoWidth says the container parsed and reports dimensions. It does not say a frame decoded: that claim
        // rests on currentTime advancing in the playback observation below, and is asserted there.
        assert(decoded.videoWidth > 0, `the player's video reports videoWidth ${decoded.videoWidth}, so its container never parsed`);
        const played = await page.evaluate(async (selectors) => {
          const video = document.querySelector(`${selectors.shell} video`);
          video.muted = true;
          const outcome = await Promise.race([
            video.play().then(() => "started", (error) => `play() rejected: ${error instanceof Error ? error.message : String(error)}`),
            new Promise((resolve) => setTimeout(() => resolve("play() did not settle within 3s"), 3000)),
          ]);
          if (outcome !== "started") return outcome;
          // Playback has to advance, but when it does is the decoder's business, not the assertion's: a runner that has
          // just started a browser can take longer than a fixed 400 ms to produce the first frame, and a single sample
          // at 400 ms can then only produce a false red. So poll instead of sampling once. The bound is the claim: a
          // video that has not advanced in three seconds is not warming up, it is not playing.
          const deadline = Date.now() + 3000;
          while (Date.now() < deadline && video.currentTime === 0) {
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          return video.currentTime;
        }, { shell: shellSelector });
        assert(typeof played === "number", String(played));
        assert(played > 0, `playback did not advance: currentTime ${played} after 3s of polling`);
      },
    },
    {
      // A range input that moves while the video does not is a picture of a control. The media has to report a
      // seekable range first: without one this would be measuring the fixture rather than the player, and that is
      // exactly how the first version of this check failed.
      name: "the seek control moves the video to the point it is dragged to",
      run: async (page) => {
        await openPlayablePlayer(page);
        const media = await page.evaluate((selector) => {
          const video = document.querySelector(`${selector} video`);
          return {
            duration: video.duration,
            seekableLength: video.seekable.length,
            seekableEnd: video.seekable.length > 0 ? video.seekable.end(0) : 0,
          };
        }, shellSelector);
        assert(
          media.seekableLength > 0 && media.seekableEnd > 0.2,
          `the media reports a seekable range of ${media.seekableEnd}s of ${media.duration}s, so no seek can be observed in this app`,
        );
        await seekTo(page, 50);
        await step("the video moves to the point the control was dragged to", () =>
          page.waitForFunction((selector) => (document.querySelector(`${selector} video`)?.currentTime ?? 0) > 0.2, shellSelector, { timeout: 5000 }));
        const current = await playhead(page);
        assert(
          current > media.duration * 0.3 && current < media.duration * 0.7,
          `dragging the seek control to 50% left the video at ${current} of ${media.duration}`,
        );
      },
    },
    {
      // The skip buttons advertise a number in their own attributes, and the video has to move by it. The clip is a
      // second long and the buttons skip ten, so the honest observable is the clamp: forward reaches the end, back
      // reaches the start, and a button wired to nothing leaves the playhead where it was.
      name: "the skip controls move the playhead to the bound they skip past",
      run: async (page) => {
        await openPlayablePlayer(page);
        const duration = await page.evaluate((selector) => document.querySelector(`${selector} video`).duration, shellSelector);
        await page.hover(shellSelector);
        await seekTo(page, 50);
        await page.click("[data-rx-video-skip-forward-button]");
        await step("skipping forward past the end lands at the end", () => waitForPlayheadAt(page, "end"));
        await page.hover(shellSelector);
        await seekTo(page, 50);
        await page.click("[data-rx-video-skip-back-button]");
        await step("skipping back past the start lands at the start", () => waitForPlayheadAt(page, "start"));
        const ended = await playhead(page);
        assert(ended < 0.15, `skipping back from the middle left the playhead at ${ended} of ${duration}`);
      },
    },
    {
      // The zones are the stage itself: the left third skips back, the right third skips forward, the middle toggles
      // playback. The zone elements are decorations with pointer-events: none, so a click over them lands on the stage
      // and the stage computes the third from the pointer. Driving the elements would test nothing a visitor can do.
      name: "the stage zones skip and toggle playback",
      run: async (page) => {
        await openPlayablePlayer(page);
        const stageBox = await page.evaluate((selector) => {
          const box = document.querySelector(`${selector} [data-rx-video-stage]`).getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height };
        }, shellSelector);
        const clickAt = (fraction) => page.mouse.click(stageBox.x + stageBox.width * fraction, stageBox.y + stageBox.height / 2);
        await seekTo(page, 50);
        await clickAt(0.9);
        await step("the right third skips forward to the end", () => waitForPlayheadAt(page, "end"));
        await seekTo(page, 50);
        await clickAt(0.1);
        await step("the left third skips back to the start", () => waitForPlayheadAt(page, "start"));
        const pausedBefore = await page.evaluate((selector) => document.querySelector(`${selector} video`).paused, shellSelector);
        await clickAt(0.5);
        await step("the middle toggles playback", () =>
          page.waitForFunction(({ selector, wasPaused }) => document.querySelector(`${selector} video`)?.paused === !wasPaused, { selector: shellSelector, wasPaused: pausedBefore }, { timeout: 5000 }));
      },
    },
    {
      // The first frame of a client navigation is the frame the visitor sees. The player's rules have to be in the
      // document before the player's markup is, or a frame paints the video unstyled: the stylesheet travels in the
      // route payload for exactly this reason.
      name: "a client navigation to a video page applies the rules before the first frame",
      run: async (page) => {
        await page.goto(url("/bc-plain"));
        await page.waitForSelector("#to-video");
        await page.evaluate((selectors) => {
          globalThis.__rxOrder = [];
          globalThis.__rxFrames = [];
          globalThis.__rxSampling = true;
          const seen = (node, selector) =>
            node.nodeType === 1 && (node.matches(selector) || Boolean(node.querySelector(selector)));
          new MutationObserver((records) => {
            for (const record of records) {
              for (const node of record.addedNodes) {
                if (seen(node, selectors.style)) globalThis.__rxOrder.push("style");
                if (seen(node, selectors.shell)) globalThis.__rxOrder.push("shell");
              }
            }
          }).observe(document.documentElement, { childList: true, subtree: true });
          // A frame is what paints, so every animation frame records the state it would paint with.
          const sample = () => {
            const shell = document.querySelector(selectors.shell);
            if (shell) {
              const video = shell.querySelector("video");
              globalThis.__rxFrames.push({
                style: Boolean(document.querySelector(selectors.style)),
                background: video ? getComputedStyle(video).backgroundColor : null,
              });
            }
            if (globalThis.__rxSampling) requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
        }, { shell: shellSelector, style: videoStyleSelector });
        await clientNavigation(page, "#to-video");
        await step("the navigated page renders the player", () => page.waitForSelector("#video-title", { timeout: 8000 }));
        await step("the navigated player decodes", () =>
          page.waitForFunction((selectors) => document.querySelector(`${selectors.shell} video`)?.readyState >= 1, { shell: shellSelector }, { timeout: 10_000 }));
        await sleep(page, 400);
        const record = await page.evaluate(() => {
          globalThis.__rxSampling = false;
          return { order: globalThis.__rxOrder, frames: globalThis.__rxFrames };
        });
        const state = await readPlayer(page);
        assert(state.shells === 1, `after the navigation the page carries ${state.shells} video shells`);
        assert(state.videoStyles === 1, `after the navigation the page carries ${state.videoStyles} ${videoStyleSelector} element(s), expected 1`);
        assert(state.readyState >= 1 && state.videoWidth > 0, `the navigated player never decoded (readyState ${state.readyState}, videoWidth ${state.videoWidth})`);
        const styleIndex = record.order.indexOf("style");
        const shellIndex = record.order.indexOf("shell");
        assert(styleIndex !== -1, "the player's stylesheet never entered the document on a client navigation");
        assert(
          shellIndex === -1 || styleIndex < shellIndex,
          `the player's markup entered the document before its stylesheet (${record.order.join(" then ")})`,
        );
        assert(record.frames.length > 0, "no frame was sampled with the player in the document");
        const unstyled = record.frames.filter((frame) => !frame.style || frame.background !== "rgb(2, 6, 23)");
        assert(
          unstyled.length === 0,
          `${unstyled.length} of ${record.frames.length} frames would paint the player without its rules `
            + `(first: style=${unstyled[0]?.style}, background=${unstyled[0]?.background})`,
        );
      },
    },
    {
      // The default indicator is the attribute the runtime sets plus the built-in CSS, and it creates no element. A
      // build that appends its own bar changes what the page paints and what the app's own CSS has to fight.
      name: "the default indicator draws from the route attribute and creates no element",
      run: async (page) => {
        await page.goto(url("/bc-plain"));
        await page.waitForSelector("#to-slow");
        await clientNavigation(page, "#to-slow");
        // Read the element count before waiting for the mark: a build that creates its own bar does it when the
        // navigation starts, and this check is about that element, so it has to fail on it rather than on a mark that
        // a build without data tracking may never show for a frame.
        const created = await page.evaluate(() => document.querySelectorAll("[data-rx-loading-indicator]").length);
        assert(created === 0, `the runtime created ${created} [data-rx-loading-indicator] element(s) on a page that ships none`);
        await step("the route container is marked loading", () =>
          page.waitForFunction(() => document.getElementById("__resux")?.getAttribute("data-route-transition") === "loading", null, { timeout: 8000 }));
        const state = await readLoading(page);
        assert(state.elements === 0, `the runtime created ${state.elements} [data-rx-loading-indicator] element(s) on a page that ships none`);
        assert(state.busy === "true", `the route container is marked loading but aria-busy is ${state.busy}`);
        assert(state.builtInContent === '""', `the built-in bar is not drawn: the route container's ::before content is ${state.builtInContent}`);
        assert(state.builtInHeight === "3px", `the built-in bar is ${state.builtInHeight} tall, expected 3px`);
        await step("the mark clears when the page settles", () =>
          page.waitForFunction(() => !document.getElementById("__resux")?.hasAttribute("data-route-transition"), null, { timeout: 8000 }));
        const cleared = await readLoading(page);
        assert(cleared.mark === null && cleared.busy === null, `the mark did not clear when the page settled (mark ${cleared.mark}, aria-busy ${cleared.busy})`);
      },
    },
    {
      // A page whose data is still loading is still a page that is loading. The router settles when the markup swaps,
      // and the mark has to outlive it until the request that fills the page finishes.
      name: "a slow data request keeps the mark up after the router settles",
      run: async (page) => {
        await page.goto(url("/bc-plain"));
        await page.waitForSelector("#to-slow");
        await clientNavigation(page, "#to-slow");
        await step("the destination renders while its request runs", () => page.waitForSelector("#slow-title", { timeout: 8000 }));
        // The default bar waits 120ms before it paints, so the request has to still be running when the mark appears.
        // That is the whole claim, and a build that only marks the router never reaches this state at all.
        await step("the mark appears while the destination's request is still running", () =>
          page.waitForFunction(() => {
            const root = document.getElementById("__resux");
            const state = document.querySelector("#slow-state")?.textContent?.trim();
            return state === "pending" && root?.getAttribute("data-route-transition") === "loading";
          }, null, { timeout: 5000 }));
        const during = await readLoading(page);
        assert(during.slowState === "pending", `the destination's request had already finished (${during.slowState}) when the mark was read`);
        assert(during.busy === "true", `aria-busy is ${during.busy} while the destination's request is still running`);
        await step("the mark clears once the request that filled the page finishes", async () => {
          await page.waitForFunction(() => document.querySelector("#slow-state")?.textContent?.trim() === "loaded", null, { timeout: 8000 });
          await page.waitForFunction(() => !document.getElementById("__resux")?.hasAttribute("data-route-transition"), null, { timeout: 8000 });
        });
      },
    },
    {
      // An app that ships its own indicator keeps it: the runtime adopts that element, marks the document root so the
      // built-in bar stands down, and drives the element's progress instead of drawing a second bar beside it.
      name: "a shipped indicator is adopted, is the only bar, and its progress advances",
      run: async (page) => {
        await page.goto(url("/bc-plain"));
        await page.waitForSelector("#to-slow-indicator");
        await clientNavigation(page, "#to-slow-indicator");
        await step("the shipped element becomes visible during the transition", () =>
          page.waitForFunction(() => {
            const element = document.querySelector("[data-rx-loading-indicator]");
            return Boolean(element) && element.hidden === false;
          }, null, { timeout: 8000 }));
        const first = await readLoading(page);
        assert(first.elements === 1, `the page carries ${first.elements} [data-rx-loading-indicator] element(s), expected the one it ships`);
        assert(first.adopted, "the runtime did not mark the document root when it adopted the shipped element");
        assert(first.builtInContent === "none", `the built-in bar still draws beside the shipped element (::before content is ${first.builtInContent})`);
        assert(["start", "fetching", "swapping"].includes(first.state), `the shipped element is in state "${first.state}" while a transition is running`);
        await sleep(page, 400);
        const second = await readLoading(page);
        assert(second.hidden === false, "the shipped element hid before the transition finished");
        assert(
          typeof first.progress === "number" && typeof second.progress === "number" && second.progress > first.progress,
          `the shipped element's progress did not advance (${first.progress}% then ${second.progress}%)`,
        );
        await step("the shipped element hides once the page has settled", async () => {
          await page.waitForFunction(() => document.querySelector("#slow-state")?.textContent?.trim() === "loaded", null, { timeout: 8000 });
          await page.waitForFunction(() => document.querySelector("[data-rx-loading-indicator]")?.hidden === true, null, { timeout: 8000 });
        });
      },
    },
    {
      // A player whose buttons do nothing is a player that renders. The toggle has to reach the element and change
      // what it is doing, and the button's own accessible name has to follow, or a screen reader announces "Play"
      // over a playing video.
      name: "the player's custom controls play, pause and mute the video",
      run: async (page) => {
        await page.goto(url("/bc-video"));
        await page.waitForSelector(`${shellSelector} video`);
        await step("the player's video loads metadata", () =>
          page.waitForFunction((selector) => document.querySelector(`${selector} video`)?.readyState >= 1, shellSelector, { timeout: 10_000 }));
        const state = () =>
          page.evaluate((selector) => {
            const shell = document.querySelector(selector);
            const video = shell.querySelector("video");
            const toggle = shell.querySelector("[data-rx-video-toggle]");
            return {
              paused: video.paused,
              muted: video.muted,
              toggleLabel: toggle ? toggle.getAttribute("aria-label") : null,
              controlsReady: shell.dataset.rxVideoControlsReady,
            };
          }, shellSelector);
        const start = await state();
        assert(start.controlsReady === "true", `the player's custom controls are not ready (data-rx-video-controls-ready=${start.controlsReady})`);
        assert(start.paused === true, "the player started playing before any control was touched");
        // The controls hide while the video plays, so the pointer has to be over the player before the button is
        // clickable: that is how a visitor reaches it too.
        await page.hover(shellSelector);
        await page.click("[data-rx-video-toggle]");
        await step("the video plays after the toggle is clicked", () =>
          page.waitForFunction((selector) => document.querySelector(`${selector} video`)?.paused === false, shellSelector, { timeout: 5000 }));
        const playing = await state();
        assert(playing.toggleLabel === "Pause video", `the toggle still announces ${JSON.stringify(playing.toggleLabel)} while the video plays`);
        await page.hover(shellSelector);
        await page.click("[data-rx-video-toggle]");
        await step("the video pauses after the toggle is clicked again", () =>
          page.waitForFunction((selector) => document.querySelector(`${selector} video`)?.paused === true, shellSelector, { timeout: 5000 }));
        const paused = await state();
        assert(paused.toggleLabel === "Play video", `the toggle announces ${JSON.stringify(paused.toggleLabel)} while the video is paused`);
        await page.hover(shellSelector);
        await page.click("[data-rx-video-mute]");
        await step("the video mutes when the mute control is clicked", () =>
          page.waitForFunction((selector) => document.querySelector(`${selector} video`)?.muted === true, shellSelector, { timeout: 5000 }));
        await page.click("[data-rx-video-mute]");
        await step("the video unmutes when the mute control is clicked again", () =>
          page.waitForFunction((selector) => document.querySelector(`${selector} video`)?.muted === false, shellSelector, { timeout: 5000 }));
      },
    },
    {
      // The player's rules are added once per document, not once per navigation to a player: a visitor who goes
      // back and forth would otherwise accumulate a copy of the same 6.5 KB stylesheet per visit, and the rules that
      // decide the layout would be applied by whichever copy happened to come last.
      name: "a second client navigation to a video page reuses the player's rules instead of adding another copy",
      run: async (page) => {
        await page.goto(url("/bc-plain"));
        await page.waitForSelector("#to-video");
        await clientNavigation(page, "#to-video");
        await step("the first navigation renders the player", () => page.waitForSelector("#video-title", { timeout: 8000 }));
        const first = await readPlayer(page);
        assert(first.videoStyles === 1, `the first navigation left ${first.videoStyles} ${videoStyleSelector} element(s), expected 1`);
        await clientNavigation(page, "#to-plain");
        await step("the way back renders the plain page", () => page.waitForSelector("#title", { timeout: 8000 }));
        await clientNavigation(page, "#to-video");
        await step("the second navigation renders the player", () => page.waitForSelector("#video-title", { timeout: 8000 }));
        await sleep(page, 300);
        const second = await readPlayer(page);
        assert(second.videoStyles === 1, `two navigations to a player left ${second.videoStyles} ${videoStyleSelector} element(s), expected 1`);
        assert(
          second.stageOverflow === "hidden" && second.background === "rgb(2, 6, 23)",
          `the player's rules stopped applying after the second navigation (stage overflow ${second.stageOverflow}, video background ${second.background})`,
        );
      },
    },
    {
      // Reduced motion is not the absence of the mark: the page is still loading, so the bar still has to be there.
      // What goes is the sweep, because the visitor asked the system not to animate.
      name: "the loading mark still shows, and does not animate, under prefers-reduced-motion",
      run: async (page) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(url("/bc-plain"));
        await page.waitForSelector("#to-slow");
        await clientNavigation(page, "#to-slow");
        await step("the route container is marked loading under reduced motion", () =>
          page.waitForFunction(() => document.getElementById("__resux")?.dataset.routeTransition === "loading", null, { timeout: 8000 }));
        const reduced = await page.evaluate(() => {
          const root = document.getElementById("__resux");
          const bar = getComputedStyle(root, "::before");
          return { content: bar.content, animationName: bar.animationName, transform: bar.transform };
        });
        assert(reduced.content === '""', `the mark is not drawn under reduced motion: the route container's ::before content is ${reduced.content}`);
        assert(reduced.animationName === "none", `the mark still animates under reduced motion (animation-name ${reduced.animationName})`);
        assert(reduced.transform === "none", `the mark is still transformed under reduced motion (transform ${reduced.transform})`);
      },
    },
    {
      // Volume is two behaviours on one control: the slider sets the level, and zero mutes. The second matters
      // because a video at volume 0 that reports itself unmuted is silent with nothing saying why.
      name: "the volume control sets the video's volume, and mutes it at zero",
      run: async (page) => {
        await openPlayer(page);
        const volume = await page.evaluate((selector) => {
          const shell = document.querySelector(selector);
          const video = shell.querySelector("video");
          const input = shell.querySelector("[data-rx-video-volume]");
          if (!input) return { error: "the player renders no volume control" };
          input.value = "0.25";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          const quarter = { volume: video.volume, muted: video.muted };
          input.value = "0";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          return { quarter, zero: { volume: video.volume, muted: video.muted } };
        }, shellSelector);
        assert(!volume.error, volume.error);
        assert(
          Math.abs(volume.quarter.volume - 0.25) < 0.01 && volume.quarter.muted === false,
          `the volume control left volume at ${volume.quarter.volume} (muted ${volume.quarter.muted}) instead of 0.25 and unmuted`,
        );
        assert(volume.zero.muted === true, `the video reports itself unmuted at volume ${volume.zero.volume}`);
      },
    },
    {
      // The speed control cycles the rate, so the observable is the rate itself: a button that paints a label and
      // changes nothing looks right in a screenshot and is useless.
      name: "the speed control changes the playback rate",
      run: async (page) => {
        await openPlayer(page);
        const speed = await page.evaluate((selector) => {
          const shell = document.querySelector(selector);
          const video = shell.querySelector("video");
          const button = shell.querySelector("[data-rx-video-speed]");
          if (!button) return { error: "the player renders no speed control" };
          const before = video.playbackRate;
          button.click();
          return { before, after: video.playbackRate };
        }, shellSelector);
        assert(!speed.error, speed.error);
        assert(
          Number.isFinite(speed.after) && speed.after > 0 && speed.after !== speed.before,
          `the speed control left the playback rate at ${speed.after}, unchanged from ${speed.before}`,
        );
      },
    },
    {
      // Fullscreen is the one control whose effect is outside the player: the browser's own fullscreen element has
      // to become the shell, and the same control has to bring it back.
      name: "the fullscreen control puts the player in fullscreen and takes it out again",
      run: async (page) => {
        await openPlayer(page);
        await page.hover(shellSelector);
        await page.click("[data-rx-video-fullscreen]");
        await step("the player enters fullscreen", () =>
          page.waitForFunction((selector) => document.fullscreenElement === document.querySelector(selector), shellSelector, { timeout: 5000 }));
        await page.hover(shellSelector);
        await page.click("[data-rx-video-fullscreen]");
        await step("the player leaves fullscreen", () =>
          page.waitForFunction(() => document.fullscreenElement === null, null, { timeout: 5000 }));
      },
    },
    {
      // A quality menu that renders and does nothing is the case that passes by accident, so this reads the three
      // things that have to follow the selection: the quality the shell reports as active, the source the element is
      // pointed at, and the size of the picture it actually decoded. The last one cannot be faked by a menu that only
      // rewrites attributes: the two renditions are different files, 160x90 and 640x360.
      //
      // The renditions are files rather than a quality list of bare numbers on purpose. Numbers make the player point
      // at /__resux/video?quality=..., which is a server-side transcode: on a machine without ffmpeg that endpoint
      // answers 501 and the element never gets media, so the check would be red for a reason that has nothing to do
      // with the player.
      name: "the quality selector changes the quality the video plays",
      run: async (page) => {
        await page.goto(url("/bc-quality"));
        await page.waitForSelector(`${shellSelector} video`);
        await step("the video has data to seek in", () =>
          page.waitForFunction((selector) => document.querySelector(`${selector} video`)?.readyState >= 1, shellSelector, { timeout: 10_000 }));
        const before = await page.evaluate((selector) => {
          const shell = document.querySelector(selector);
          const select = shell.querySelector("[data-rx-video-quality]");
          const video = shell.querySelector("video");
          return {
            options: select ? [...select.options].map((option) => option.value) : [],
            selected: select ? select.value : null,
            active: shell.getAttribute("data-rx-video-active-quality"),
            source: video.currentSrc || video.getAttribute("src") || "",
            width: video.videoWidth,
          };
        }, shellSelector);
        assert(before.options.length >= 2, `the player renders ${before.options.length} quality option(s), so there is nothing to switch to`);
        const target = before.options.find((option) => option !== before.selected);
        assert(target, `every quality option is already selected (${before.options.join(", ")})`);
        await page.evaluate(({ selector, quality }) => {
          const select = document.querySelector(selector).querySelector("[data-rx-video-quality]");
          select.value = quality;
          select.dispatchEvent(new Event("change", { bubbles: true }));
        }, { selector: shellSelector, quality: target });
        await step("the shell reports the chosen quality as active", () =>
          page.waitForFunction(({ selector, quality }) => document.querySelector(selector).getAttribute("data-rx-video-active-quality") === quality, { selector: shellSelector, quality: target }, { timeout: 5000 }));
        await step("the element decodes the rendition the selection names", () =>
          page.waitForFunction(({ selector, width }) => {
            const video = document.querySelector(selector)?.querySelector("video");
            return Boolean(video) && video.videoWidth > width;
          }, { selector: shellSelector, width: before.width }, { timeout: 10_000 }));
        const after = await page.evaluate((selector) => {
          const shell = document.querySelector(selector);
          const video = shell.querySelector("video");
          return {
            source: video.currentSrc || video.getAttribute("src") || "",
            active: shell.getAttribute("data-rx-video-active-quality"),
            width: video.videoWidth,
          };
        }, shellSelector);
        assert(after.active === target, `the shell reports ${after.active} after ${target} was chosen`);
        assert(
          after.source !== before.source && after.source.includes(target.replace(/p$/, "")),
          `the source did not follow the quality: ${before.source} then ${after.source}`,
        );
        assert(
          after.width > before.width,
          `the element still decodes a ${after.width}px-wide picture after ${target} was chosen, so the source changed and the rendition did not`,
        );
      },
    },
    {
      // Double-click is the other way into fullscreen, and it only counts in the middle third: a double-click over a
      // side third is two skips, which the zones check already covers.
      name: "double-clicking the middle of the stage enters fullscreen",
      run: async (page) => {
        await openPlayablePlayer(page);
        const box = await page.evaluate((selector) => {
          const stage = document.querySelector(`${selector} [data-rx-video-stage]`).getBoundingClientRect();
          return { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 };
        }, shellSelector);
        await page.mouse.dblclick(box.x, box.y);
        await step("the player enters fullscreen on a double click", () =>
          page.waitForFunction((selector) => document.fullscreenElement === document.querySelector(selector), shellSelector, { timeout: 5000 }));
        await page.evaluate(() => document.exitFullscreen?.());
        await step("fullscreen is left again", () =>
          page.waitForFunction(() => document.fullscreenElement === null, null, { timeout: 5000 }));
      },
    },
    {
      // The shipped indicator is a live region, so what it says is the product: a bar that advances its width while
      // its aria-valuenow stays at 0 tells a screen reader nothing at all.
      name: "the shipped indicator announces its progress while the page loads",
      run: async (page) => {
        await page.goto(url("/bc-plain"));
        await page.waitForSelector("#to-slow-indicator");
        // Sample the announcement for as long as the page is navigating, tagging every sample with the transition it
        // belongs to. Reading once, sleeping and reading again compares across transitions: the bar reaches 100 as one
        // completes and the next starts at 22, which is correct and read as backwards about one run in four.
        await page.evaluate(() => {
          const root = document.getElementById("__resux");
          const state = { transition: 0, current: 0, samples: [] };
          globalThis.__rxProgress = state;
          const read = () => {
            const bar = document.querySelector("[data-rx-loading-indicator] [role='progressbar']");
            if (!bar) return null;
            return { value: Number(bar.getAttribute("aria-valuenow")), text: bar.getAttribute("aria-valuetext") ?? "" };
          };
          const sample = () => {
            const now = read();
            if (!now) return;
            const pending = root.hasAttribute("data-route-transition");
            if (pending && state.current === 0) state.current = state.transition += 1;
            if (state.current === 0) return;
            state.samples.push({ transition: state.current, value: now.value, text: now.text, pending });
            if (!pending) state.current = 0;
          };
          globalThis.__rxProgressTimer = setInterval(sample, 20);
          sample();
        });
        await clientNavigation(page, "#to-slow-indicator");
        await step("the indicator reports progress while the transition runs", () =>
          page.waitForFunction(() => globalThis.__rxProgress.samples.some((entry) => entry.value > 0), null, { timeout: 8000 }));
        // Let the transition that is running finish, so a build that announces nothing has had its whole window.
        await page.waitForFunction(
          () => !document.getElementById("__resux").hasAttribute("data-route-transition"),
          null,
          { timeout: 8000 },
        ).catch(() => {});
        const recorded = await page.evaluate(() => {
          clearInterval(globalThis.__rxProgressTimer);
          return globalThis.__rxProgress.samples;
        });
        assert(recorded.length > 0, "the indicator never appeared during the transition, so nothing was announced");
        const failure = progressAnnouncementFailure(recorded);
        assert(failure === null, failure ?? "");
      },
    },
    {
      // Two timing rules the bar is built on: it waits before it appears, so a fast navigation paints nothing, and it
      // stays long enough to be seen once it does. Both assertions are lower bounds, so a slow machine cannot fail
      // them; only a build that stopped waiting, or stopped holding, can.
      name: "the loading mark waits before it appears, and stays long enough to be seen",
      run: async (page) => {
        const watch = () => page.evaluate(() => {
          globalThis.__rxMarks = [];
          globalThis.__rxT0 = performance.now();
          const root = document.getElementById("__resux");
          new MutationObserver(() => {
            globalThis.__rxMarks.push({ on: root.hasAttribute("data-route-transition"), t: performance.now() });
          }).observe(root, { attributes: true, attributeFilter: ["data-route-transition"] });
        });
        const openPlain = async (link) => {
          await page.goto(url("/bc-plain"));
          await page.waitForSelector(link);
          await page.click("#warm");
          await step("the client runtime loads", () =>
            page.waitForFunction(() => globalThis.__RESUX_INSTALLED__ === true, null, { timeout: 15_000 }));
          await watch();
          await page.click(link);
        };
        await openPlain("#to-slow");
        await step("the mark appears on the slow navigation", () =>
          page.waitForFunction(() => (globalThis.__rxMarks ?? []).some((mark) => mark.on), null, { timeout: 8000 }));
        const appeared = await page.evaluate(() => globalThis.__rxMarks.find((mark) => mark.on).t - globalThis.__rxT0);
        assert(
          appeared >= 100,
          `the mark appeared ${Math.round(appeared)}ms after the navigation started, so the bar does not wait before it paints`,
        );

        await openPlain("#to-brief");
        await step("the mark appears and clears on the brief navigation", () =>
          page.waitForFunction(() => {
            const marks = globalThis.__rxMarks ?? [];
            return marks.some((mark) => mark.on) && marks.some((mark) => !mark.on);
          }, null, { timeout: 8000 }));
        const visible = await page.evaluate(() => {
          const marks = globalThis.__rxMarks ?? [];
          const on = marks.find((mark) => mark.on);
          const off = marks.find((mark) => !mark.on);
          return off.t - on.t;
        });
        assert(
          visible >= 250,
          `the mark was on screen for ${Math.round(visible)}ms, so it can be gone before the eye registers it`,
        );
      },
    },
    {
      // The compiler's shape test says the handler body carries `unref(studio).label`. It does not say the handler can
      // reach `unref`: that comes from the destructure at the top of the setup, and only because the handler is
      // emitted inside the setup, after it. A handler hoisted to module scope keeps every compile-level assertion
      // green and throws on every click of this shape, so this clicks it and reads what the handler recorded. The
      // page's own spans are the control: they say the page's member reads worked whether or not the handler did.
      name: "a member read inside an inline handler runs on click and records the unwrapped value",
      run: async (page) => {
        await page.goto(url("/bc-composable-ref"));
        await page.waitForSelector("#cr-read");
        const textOf = async (selector) => (await page.textContent(selector))?.trim() ?? "MISSING";
        const label = await textOf("#cr-label");
        assert(label === "composable-label", `the page rendered ${JSON.stringify(label)} for the composable member read`);
        const inlineLabel = await textOf("#cr-inline-label");
        assert(inlineLabel === "inline-label", `the page rendered ${JSON.stringify(inlineLabel)} for the inline state member read`);
        const seen = await textOf("#cr-seen");
        assert(seen === "none", `the handler's recorded value started at ${JSON.stringify(seen)} instead of "none"`);
        // The first interaction is what loads the runtime, so it is a click on the button under test either way; the
        // second one is made once the runtime is installed, so a handler that throws reports a page error here.
        await page.click("#cr-read");
        await step("the client runtime loads after the first interaction", () =>
          page.waitForFunction(() => globalThis.__RESUX_INSTALLED__ === true, null, { timeout: 15_000 }));
        await page.click("#cr-read");
        await step("the handler records the composable member value", () =>
          page.waitForFunction(() => document.querySelector("#cr-seen")?.textContent?.trim() === "composable-label", null, { timeout: 5000 }));
        await page.click("#cr-read-inline");
        await step("the handler records the inline state member value", () =>
          page.waitForFunction(() => document.querySelector("#cr-seen-inline")?.textContent?.trim() === "inline-label", null, { timeout: 5000 }));
      },
    },
    {
      // The popover's trigger is the only way in, and a div with a click handler opens for a mouse and never for a
      // keyboard. This focuses the trigger and presses Enter: only a real button turns that key into a click.
      name: "ui: the popover opens from the keyboard, and closes the same way",
      run: async (page) => {
        await openIsland(page, "/bc-ui", "BcUi");
        await step("the caller's button is the trigger", () =>
          page.waitForSelector("#ui-pop button", { timeout: 5000 }));
        // A slot trigger holding a button must not be wrapped in another button: a browser splits nested buttons into
        // two focusable controls, which is the bug this check exists for.
        const nesting = await page.evaluate(() => {
          const popover = document.querySelector("#ui-pop");
          const buttons = [...(popover?.querySelectorAll("button") ?? [])];
          return {
            nested: buttons.filter((button) => button.parentElement?.closest("button")).length,
            count: buttons.length,
          };
        });
        assert(nesting.nested === 0, `${nesting.nested} button(s) are inside another button`);
        assert(nesting.count === 1, `the popover renders ${nesting.count} buttons, expected the caller's one`);
        await page.focus("#ui-pop button");
        const focused = await page.evaluate(() => document.activeElement?.tagName ?? "nothing");
        assert(focused === "BUTTON", `focusing the popover trigger landed on ${focused}`);
        await page.keyboard.press("Enter");
        await step("the popover body appears after Enter", () =>
          page.waitForSelector("#ui-pop-body", { state: "visible", timeout: 5000 }));
        await page.keyboard.press("Enter");
        await step("the popover body goes away after a second Enter", () =>
          page.waitForSelector("#ui-pop-body", { state: "detached", timeout: 5000 }));
      },
    },
    {
      // Hover is the whole of the tooltip's contract, and only a real pointer produces it.
      name: "ui: the tooltip shows its text on hover and takes it away on leave",
      run: async (page) => {
        await openIsland(page, "/bc-ui", "BcUi");
        await page.waitForSelector("#ui-tip-target");
        assert((await page.locator("#ui-tip .rx-tooltip").count()) === 0, "the tooltip was on screen before any pointer reached it");
        await page.hover("#ui-tip-target");
        await step("the tooltip appears on hover", () =>
          page.waitForSelector("#ui-tip .rx-tooltip", { state: "visible", timeout: 5000 }));
        const text = (await page.textContent("#ui-tip .rx-tooltip"))?.trim();
        assert(text === "Copy link", `the tooltip showed ${JSON.stringify(text)}`);
        await page.mouse.move(0, 0);
        await step("the tooltip goes away when the pointer leaves", () =>
          page.waitForSelector("#ui-tip .rx-tooltip", { state: "detached", timeout: 5000 }));
      },
    },
    {
      name: "ui: the accordion discloses its content on click, and hides it again",
      run: async (page) => {
        await openIsland(page, "/bc-ui", "BcUi");
        await page.waitForSelector("#ui-acc .rx-accordion-header");
        assert((await page.locator("#ui-acc-body").count()) === 0, "the accordion body was rendered before it was opened");
        await page.click("#ui-acc .rx-accordion-header");
        await step("the accordion body appears", () =>
          page.waitForSelector("#ui-acc-body", { state: "visible", timeout: 5000 }));
        await page.click("#ui-acc .rx-accordion-header");
        await step("the accordion body goes away again", () =>
          page.waitForSelector("#ui-acc-body", { state: "detached", timeout: 5000 }));
      },
    },
    {
      // The one control inside the dialog. Without it the only way out is the backdrop, which on a narrow screen is a
      // strip around the content.
      name: "ui: the modal closes from its own button",
      run: async (page) => {
        await openIsland(page, "/bc-ui", "BcUi");
        await page.waitForSelector("#ui-open-modal");
        await page.click("#ui-open-modal");
        await step("the modal opens", () =>
          page.waitForSelector(".rx-modal-backdrop", { state: "visible", timeout: 5000 }));
        await step("the modal has a close button", () => page.click(".rx-modal-close", { timeout: 5000 }));
        await step("the modal closes from its own button", () =>
          page.waitForSelector(".rx-modal-backdrop", { state: "detached", timeout: 5000 }));
      },
    },
    {
      // Typing and pasting into a field that is one hidden input behind decorative cells. The paste goes through the
      // real clipboard: a synthetic paste event would not insert text, so it could not prove the field takes what a
      // person actually pastes, and the cap at the field's length is what the last assertion is about.
      name: "ui: the verification code takes typing and a real paste",
      run: async (page) => {
        await openIsland(page, "/bc-ui", "BcUi");
        await page.waitForSelector("#ui-otp input");
        await page.click("#ui-otp");
        await page.keyboard.type("12");
        await step("the typed digits reach the model", () =>
          page.waitForFunction(() => document.querySelector("#ui-otp-model")?.textContent?.trim() === "12", null, { timeout: 5000 }));
        const filled = await page.locator("#ui-otp .rx-verification-code-cell[data-filled='true']").count();
        assert(filled === 2, `${filled} cells show as filled after typing 12`);
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.evaluate(() => globalThis.navigator.clipboard.writeText("9876"));
        await page.keyboard.press("ControlOrMeta+V");
        await step("the paste reaches the model, capped at the field's length", () =>
          page.waitForFunction(() => document.querySelector("#ui-otp-model")?.textContent?.trim() === "1298", null, { timeout: 5000 }));
        const complete = (await page.textContent("#ui-otp-complete"))?.trim();
        assert(complete === "1298", `the complete event carried ${JSON.stringify(complete)}`);
      },
    },
  ];
}

await main();
