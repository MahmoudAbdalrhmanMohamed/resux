import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "resuxjs/runtime";

// The custom controls carry a skip-backward and a skip-forward button. The server renders both; the client rendered
// neither, so a video the browser rendered had no skip control at all in its control bar while the server-rendered
// one had two. The markup below is the server's, fragment for fragment: same classes, same data attributes, same
// label, same hidden rule, and the same icon choice (the fallback label while the icons chunk has not loaded).

const source = getClientRuntimeSource();

const SKIP_BACK = '<button type="button" class="rx-video-btn rx-video-skip-back resux-video__control" '
  + 'data-rx-video-skip-back-button data-resux-video-control="true" aria-label="\' + escapeAttribute(skipBackwardLabel) + \'"\' '
  + '+ skipControlsHiddenAttr + \'>\' + escapeHtml(initialSkipBackIcon) + \'</button>';

const SKIP_FORWARD = '<button type="button" class="rx-video-btn rx-video-skip-forward resux-video__control" '
  + 'data-rx-video-skip-forward-button data-resux-video-control="true" aria-label="\' + escapeAttribute(skipForwardLabel) + \'"\' '
  + '+ skipControlsHiddenAttr + \'>\' + escapeHtml(initialSkipForwardIcon) + \'</button>';

function count(haystack: string, needle: string): number {
  let index = 0, found = 0;
  for (;;) {
    index = haystack.indexOf(needle, index);
    if (index < 0) return found;
    found += 1;
    index += needle.length;
  }
}

describe("client: the custom controls carry the skip buttons", () => {
  it("renders the skip-backward button the server renders", () => {
    expect(count(source, SKIP_BACK), "the skip-back button, exactly once").toBe(1);
  });

  it("renders the skip-forward button the server renders", () => {
    expect(count(source, SKIP_FORWARD), "the skip-forward button, exactly once").toBe(1);
  });

  it("hides both when skip is off, on the same rule as the server", () => {
    expect(source).toContain('const skipControlsHiddenAttr = sideSkipEnabled ? "" : " hidden";');
  });

  it("uses the fallback label until the icons chunk loads, as the server does", () => {
    expect(source).toContain('const initialSkipBackIcon = iconsLoad === "lazy" ? iconSkipBackwardFallback : iconSkipBackward;');
    expect(source).toContain('const initialSkipForwardIcon = iconsLoad === "lazy" ? iconSkipForwardFallback : iconSkipForward;');
  });

  it("keeps the skip buttons out of the compact overlay controls, as the server does", () => {
    // The server's compact bar carries the speed and quality controls only; a skip button there would be a second
    // divergence in the other direction.
    const compact = source.slice(source.indexOf("rx-video-controls-compact"));
    expect(compact.slice(0, 400)).not.toContain("data-rx-video-skip-back-button");
  });
});
