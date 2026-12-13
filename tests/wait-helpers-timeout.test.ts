import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { WAIT_BUDGET_MS, waitForCondition, waitForHtml, waitForSignal, waitForText } from "./helpers/runtime-fixtures.js";

// A wait that returns when it runs out reports a lost race as a value mismatch one line later, in whichever suite lost
// it, which is how three separate Windows failures looked like one broken setup step. These cases hold each wait to the
// other contract: when the thing never arrives, it throws and says what it was waiting for.
describe("the wait helpers report a timeout as a timeout", () => {
  it("gives a slow runner five seconds before calling a wait lost", () => {
    // The number is the fix for the windows-latest resume-loader failure: 1500 ms there ran out mid module import and
    // the scope read "0" instead of "1". Pinned so it is not quietly lowered back. The cases below pass their own
    // small budget, so this suite does not spend five seconds three times over proving a contract that is not the wait.
    expect(WAIT_BUDGET_MS).toBe(5000);
  });

  it("waitForText throws naming the text it waited for", async () => {
    const window = new Window();
    window.document.body.innerHTML = "<div data-rx-text='s0:b0'>loading</div>";

    await expect(waitForText(window, "/api/test", undefined, 300)).rejects.toThrow(
      /waitForText timed out after 300ms waiting for \[data-rx-text='s0:b0'\] to be "\/api\/test"; it was "loading"/,
    );
  }, 20_000);

  it("waitForText returns without throwing once the text matches", async () => {
    const window = new Window();
    window.document.body.innerHTML = "<div data-rx-text='s0:b0'>/api/test</div>";

    await expect(waitForText(window, "/api/test")).resolves.toBeUndefined();
  }, 20_000);

  it("waitForHtml throws naming the html it waited for", async () => {
    const window = new Window();
    window.document.body.innerHTML = "<main>Home</main>";

    await expect(waitForHtml(window, "<aside>", undefined, 300)).rejects.toThrow(
      /waitForHtml timed out after 300ms waiting for the page body to contain "<aside>"; the body was 17 characters/,
    );
  }, 20_000);

  it("waitForSignal throws naming the signal", async () => {
    delete (globalThis as { __RESUX_TEST_SIGNAL__?: unknown }).__RESUX_TEST_SIGNAL__;

    await expect(waitForSignal(undefined, 300)).rejects.toThrow(
      /waitForSignal timed out after 300ms waiting for globalThis\.__RESUX_TEST_SIGNAL__ to be set/,
    );
  }, 20_000);

  it("waitForCondition throws naming the predicate it waited for", async () => {
    await expect(waitForCondition(() => false, 50)).rejects.toThrow(
      /waitForCondition timed out after 50ms waiting for \(\) => false/,
    );
  }, 20_000);

  it("waitForCondition takes a label when the predicate would not read well", async () => {
    await expect(waitForCondition(() => false, 50, "the router to reach /shop")).rejects.toThrow(
      /waitForCondition timed out after 50ms waiting for the router to reach \/shop/,
    );
  }, 20_000);
});
