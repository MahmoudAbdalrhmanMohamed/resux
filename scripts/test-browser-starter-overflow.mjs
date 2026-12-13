// The starter wraps a long unbroken word instead of widening the page. Measured in a browser, not asserted from the
// stylesheet: the defect was a 375px viewport scrolled sideways by a long URL or token in a heading, and only a rendered
// page can say whether that still happens.
//
// The app measured here is the starter itself, scaffolded from the packed framework with the default template and a
// project name that cannot fit on one line, which is what puts an unbroken word in the heading a stranger sees first.
// Needs `playwright-core` (installed with --no-save in CI) and a Chrome or Chromium binary (CHROME_BIN, or
// google-chrome-stable / chromium on PATH), the same as the other scripts/test-browser*.mjs checks.
import { startBrowserApp } from "./browser-harness.mjs";

// The app name a user sets is the one piece of content the starter puts in a heading. This one has no separators,
// because the scaffolder title-cases a project name and a name with spaces or hyphens would arrive as short words and
// measure nothing.
const PROJECT_NAME = "starterwithasingleunbrokenwordthatcannotfitanarrowscreen";
const VIEWPORT = { width: 375, height: 812 };

let app;
let failed = false;

try {
  app = await startBrowserApp({}, "/", { template: "default", projectName: PROJECT_NAME });
  const page = await app.browser.newPage();
  await page.setViewportSize(VIEWPORT);
  await page.goto(`http://127.0.0.1:${app.port}/`, { waitUntil: "load" });
  await page.waitForSelector("h1", { timeout: 15_000 });

  const measured = await page.evaluate(() => {
    const doc = document.documentElement;
    const heading = document.querySelector("h1");
    const overflowing = [...document.querySelectorAll("body *")]
      .filter((element) => element.getBoundingClientRect().right > doc.clientWidth + 0.5)
      .length;
    return {
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      heading: (heading?.textContent ?? "").trim(),
      overflowing,
    };
  });

  // Set by hand when someone wants to look at the page rather than read a number. Taken before the checks, so a run
  // that fails still leaves the picture of what it measured.
  if (process.env.RESUX_STARTER_SCREENSHOT) {
    await page.screenshot({ path: process.env.RESUX_STARTER_SCREENSHOT, fullPage: true });
    console.log(`[browser:starter-overflow] screenshot ${process.env.RESUX_STARTER_SCREENSHOT}`);
  }

  // Without this the check could pass on a page that never rendered the long word, which is the same silent pass the
  // stylesheet assertion gave. The heading is title-cased by the scaffolder, so compare letters and digits only, and
  // require the longest word to be longer than any line could hold at 375px.
  const normalize = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const longestWord = measured.heading.split(/\s+/).sort((left, right) => right.length - left.length)[0] ?? "";
  if (normalize(measured.heading) !== normalize(PROJECT_NAME) || longestWord.length < 40) {
    throw new Error(
      `the heading does not carry one unbroken word from the project name, so nothing was measured: `
      + `${JSON.stringify(measured.heading)} (longest word ${longestWord.length} characters)`,
    );
  }
  if (measured.scrollWidth > measured.clientWidth) {
    throw new Error(
      `the starter scrolls sideways at ${VIEWPORT.width}px: scrollWidth ${measured.scrollWidth} against a `
      + `${measured.clientWidth}px viewport, ${measured.overflowing} element(s) past the right edge`,
    );
  }

  console.log(`[browser:starter-overflow] ok, scrollWidth ${measured.scrollWidth} on a ${measured.clientWidth}px viewport`);
} catch (error) {
  failed = true;
  console.error(`[browser:starter-overflow] failed: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await app?.close(failed);
}

if (failed) process.exit(1);
