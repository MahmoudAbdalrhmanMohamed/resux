// Browser resumability tests: build a real app from the packed framework and drive it in Chromium.
// Needs `playwright-core` (installed with --no-save in CI) and a Chrome or Chromium binary
// (CHROME_BIN, or google-chrome-stable / chromium on PATH).
import { fixtureFiles } from "./browser-fixtures.mjs";
import { startBrowserApp } from "./browser-harness.mjs";
import { checkNitroResponses, nitroResponseFixtures } from "./browser-nitro-responses.mjs";
import { brandedDirectiveFixtures, checkBrandedDirectives } from "./browser-branded-directives.mjs";

let app;
let failed = false;

try {
  app = await startBrowserApp({ ...fixtureFiles, ...nitroResponseFixtures, ...brandedDirectiveFixtures }, "bt-vif");
  await checkNitroResponses(app.port);
  await checkBrandedDirectives(app);
  for (const scenario of scenarios()) {
    const page = await app.browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      const url = message.location().url ?? "";
      if (message.type() === "error" && !url.includes("favicon")) errors.push(`${message.text()} (${url})`);
    });
    try {
      // A stored value the page will read before first paint, which is what a returning visitor has. It has to be in
      // place before the document's own scripts run, so it goes in as an init script rather than after the load.
      for (const [key, value] of scenario.seed ?? []) {
        await page.addInitScript(([k, v]) => {
          try { localStorage.setItem(k, v); } catch {}
        }, [key, value]);
      }
      await page.goto(`http://127.0.0.1:${app.port}/${scenario.route}`);
      await page.waitForSelector(scenario.ready, { timeout: 15_000 });
      const t = ctx(page);
      // Every scenario asserts behaviour that holds today, so a failing step fails the run and names itself. A step that
      // is expected to fail would have to say which one and why, and nothing here needs that any more: the plain-ref page
      // records the limit as the behaviour it is.
      for (const step of scenario.steps) {
        const [kind, selector, expected, label] = typeof step === "string" ? step.split("|") : step;
        try {
          if (kind === "click") await page.click(selector);
          else if (kind === "fill") await page.fill(selector, expected);
          else if (kind === "wait") await page.waitForTimeout(Number(selector) || 400);
          else if (kind === "text") await t.expectText(selector, expected, label);
          else await t.expectCount(selector, expected, label);
        } catch (error) {
          throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (errors.length) throw new Error(`browser errors: ${errors.join(" | ")}`);
      console.log(`[browser:${scenario.route}] ok`);
    } catch (error) {
      failed = true;
      console.error(`[browser:${scenario.route}] failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await page.close();
    }
  }
} catch (error) {
  failed = true;
  console.error(`[browser] failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
} finally {
  await app?.close(failed);
}

if (failed) {
  process.exitCode = 1;
} else {
  console.log("\nAll browser resumability checks passed.");
}

function ctx(page) {
  const settle = () => page.waitForTimeout(400);
  const text = async (selector) => (await page.textContent(selector))?.replace(/\s+/g, " ").trim() ?? "";
  const expectText = async (selector, expected, label) => {
    const deadline = Date.now() + 5000;
    let actual = "";
    while (Date.now() < deadline) {
      actual = await text(selector).catch(() => "");
      if (actual === expected) return;
      await page.waitForTimeout(100);
    }
    throw new Error(`${label}: expected "${expected}" at ${selector}, got "${actual}"`);
  };
  const expectCount = async (selector, expected, label) => {
    await page.waitForTimeout(300);
    const actual = await page.locator(selector).count();
    if (actual !== expected) throw new Error(`${label}: expected ${expected} of ${selector}, got ${actual}`);
  };
  return { settle, text, expectText, expectCount };
}

function scenarios() {
  return [
    {
      route: "bt-vif",
      ready: "#ssr .cb",
      steps: [
        ["text", "#ssr .cb", "0", "server card starts at 0"],
        ["click", "#ssr .cb"],
        ["text", "#ssr .cb", "1", "server card resumes on click"],
        ["click", "#t"],
        ["count", "#cond .cb", 1, "card appears inside v-if"],
        ["click", "#cond .cb"],
        ["text", "#cond .cb", "1", "browser-created card handles events"],
        ["click", "#ssr .cb"],
        ["text", "#ssr .cb", "2", "server card keeps its state"],
        ["click", "#r"],
        ["text", "#ssr .s", "one!", "slot content follows parent state"],
        ["count", "#cond .cb", 1, "card survives a parent re-render"],
      ],
    },
    {
      // v-model on a ref the compiler cannot classify. The first step reads the value the ref holds, which the input used
      // to render as "[object Object]"; typing then has to reach the ref, or the model stays at "seed" and the write is
      // the silent no-op this page exists for.
      route: "bt-vmodel-ref",
      ready: "#echo",
      steps: [
        ["text", "#echo", "seed", "the model renders the value the ref holds"],
        ["fill", "#m", "typed", "type into the bound input"],
        ["text", "#echo", "typed", "the write reached the ref the composable returned"],
      ],
    },
    {
      // v-model on a member of a composable ref: the read has to come off the ref's value (the input showed "[object
      // Object]" or nothing before) and the write has to reach the object the ref holds. A write that lands while the
      // read stays undefined is invisible until a reload, which is why the echo is read before and after.
      route: "bt-vmodel-ref-member",
      ready: "#echo",
      steps: [
        ["text", "#echo", "seed", "the member renders the value inside the ref"],
        ["fill", "#m", "typed", "type into the bound input"],
        ["text", "#echo", "typed", "the write reached the object the composable's ref holds"],
      ],
    },
    {
      // The argument, not the call: the page writes what the handler received, so a handler that ran with the ref
      // object reads "ref-object" here even though the click itself worked.
      route: "bt-handler-ref",
      ready: "#seen",
      steps: [
        ["text", "#seen", "none", "nothing recorded before the click"],
        ["click", "#r"],
        ["text", "#seen", "value:seed", "the handler received the value the ref holds, not the ref"],
        ["text", "#seen-object", "none", "nothing recorded in the object before the click"],
        ["click", "#ro"],
        ["text", "#seen-object", "value:seed", "a shorthand property hands over the value too, not the ref"],
      ],
    },
    {
      // The browser factory returns 0, so the first click producing 42 proves the SSR value (41) was serialized.
      // Another instance with the same key must keep its own value.
      route: "bt-named-state",
      ready: "#first button",
      steps: [
        ["text", "#first button", "41", "the server rendered the first instance"],
        ["text", "#second button", "41", "the server rendered the second instance"],
        ["click", "#first button"],
        ["text", "#first button", "42", "the resumed instance increments the serialized value"],
        ["text", "#second button", "41", "the same key in another instance stays independent"],
        ["click", "#second button"],
        ["text", "#second button", "42", "the second instance also resumes from its own serialized value"],
      ],
    },
    {
      // The value is this page's own scope state, so the payload carries {"count":1}, the seed writes 5 into it, and the
      // boot resumes from 5. The click is the proof: from a seeded state it reads 6, and from the server's 1 it reads 2,
      // so a run that only checked the text at first paint would pass on a page whose state the seed never reached.
      route: "bt-snapshot",
      seed: [["bt-cart", '{"count":5}']],
      ready: "#badge",
      steps: [
        ["text", "#badge", "5", "the stored value is on screen at first paint"],
        ["click", "#buy"],
        ["text", "#badge", "6", "the seeded value reached the runtime state, so the click starts from 5"],
      ],
    },
    {
      // The documented limit, recorded so it cannot drift into a claim that it works. A plain ref is not serialized into
      // the payload, so the scope state carries nothing for the seed to write: the stored 5 shows at first paint and the
      // runtime's own 1 is what the page settles on. Seeding it would mean running the page's own module before paint to
      // set the ref, which is a different feature; the docs and the changelog say so, and nothing warns about the shape
      // because the ownership check reads an empty scope state as nothing to judge.
      route: "bt-snapshot-ref",
      seed: [["bt-cart", '{"count":5}']],
      ready: "#badge",
      steps: [
        ["text", "#badge", "5", "the stored value is on screen at first paint"],
        ["click", "#buy"],
        ["text", "#badge", "2", "a plain ref keeps its own value, so the runtime's 1 is what the page settles on"],
      ],
    },
    {
      // The same page with nothing stored: the server value stands and the click starts from it.
      route: "bt-snapshot",
      ready: "#badge",
      steps: [
        ["text", "#badge", "1", "no stored value leaves the server value"],
        ["click", "#buy"],
        ["text", "#badge", "2", "the click starts from the server value"],
      ],
    },
    {
      route: "bt-query",
      ready: "#search",
      steps: [
        ["text", "#filters", "one:two", "SSR keeps the two useFetch query variants separate"],
        ["click", "#search"],
        ["text", "#result", "three & four,five:yes", "the resumed handler sends repeated encoded query values"],
      ],
    },
    {
      route: "bt-dynamic",
      ready: "#dyn .badge",
      steps: [
        ["click", "#s"],
        ["count", "#dyn .card", 1, "component :is swaps to the card"],
        ["click", "#s"],
        ["count", "#dyn .badge", 1, "component :is swaps back to the badge"],
        ["click", "#dyn .bb"],
        ["text", "#dyn .bb", "1", "swapped component handles events"],
      ],
    },
    {
      route: "bt-emit",
      ready: "#ssr .em",
      steps: [
        ["text", "#total", "total=0", "start"],
        ["click", "#ssr .em"],
        ["text", "#total", "total=10", "server child emit reaches the parent"],
        ["click", "#ssr .em"],
        ["text", "#total", "total=20", "second emit"],
        ["click", "#t"],
        ["count", "#cond .em", 1, "child appears inside v-if"],
        ["click", "#cond .em"],
        ["text", "#total", "total=30", "browser-created child emit reaches the parent"],
      ],
    },
    {
      route: "bt-slots",
      ready: "#x .ls",
      steps: [
        ["text", "#x .hd", "H:L:0", "scoped header slot renders on the server"],
        ["text", "#x li:first-child", "a-0-L", "default scoped slot renders per item"],
        ["click", "#x .bump"],
        ["text", "#x li:first-child", "a-1-L", "per-item slot updates"],
        ["text", "#x .hd", "H:L:1", "scoped header slot outside a block follows the child"],
        ["click", "#x .pin"],
        ["click", "#x .bump"],
        ["text", "#x li:first-child", "a-2-L!", "per-item slot reads fresh parent state"],
        ["text", "#x .hd", "H:L!:2", "scoped header slot reads fresh parent state"],
        ["text", "#x .ft", "Default footer", "fallback content renders for a missing slot"],
      ],
    },
    {
      route: "bt-props",
      ready: "#t",
      steps: [
        "click|#t",
        "text|#x .pn|1-solo|browser-created child gets its first props",
        "click|#x .pb",
        "click|#x .pb",
        "text|#x .pb|2|child counter state",
        "click|#i",
        "text|#x .pn|2-solo|prop change reaches the child",
        "text|#x .pb|2|child state survives a prop change",
        "text|#l .pn >> nth=1|2-b|v-for children get the new prop",
        "click|#l .pb >> nth=1",
        "click|#i",
        "text|#l .pn >> nth=1|3-b|second prop change",
        "text|#l .pb >> nth=1|1|v-for child state survives a prop change",
        "text|#x .pb|2|other child state also survives",
      ],
    },
    {
      route: "bt-flip",
      ready: "#x .pn",
      steps: [
        ["text", "#x .pb", "hello", "slot inside v-if renders on the server"],
        ["click", "#x .pf"],
        ["count", "#x .pb", 0, "v-if hides the slot"],
        ["click", "#x .pf"],
        ["text", "#x .pb", "hello", "slot content comes back after a re-render"],
      ],
    },
    {
      route: "bt-native",
      ready: "#x .plain",
      steps: [
        ["text", "#x .c", "0", "start"],
        ["click", "#x .plain >> nth=0"],
        ["text", "#x .c", "1", "native click on a component tag"],
        ["click", "#x .plain >> nth=2"],
        ["text", "#x .c", "21", "native click on a v-for child uses its local"],
        ["click", "#x .t"],
        ["count", "#x .plain", 4, "block child appears"],
        ["click", "#x .plain >> nth=1"],
        ["text", "#x .c", "22", "native click on a browser-created child"],
        ["click", "#x .plain >> nth=2"],
        ["text", "#x .c", "32", "v-for child still works after the block"],
      ],
    },
  ];
}

