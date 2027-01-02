import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "resuxjs/runtime";

// The video shell is written twice: renderResuxVideo on the server and renderClientResuxVideo in the browser. The
// shell carries what the media runtime reads back later - the icon glyphs, the speed-persistence switch, the feedback
// element it writes into - so a shell the browser rendered has to carry the same set, or a configured icon, a
// persisted speed and every "1.5x" / error message silently fall back to a default that only the server's shell ever
// overrode. The client carried 12 of the server's 22 icon attributes, no iconSet lookup, no persist-speed pair, no
// feedback element, and aria-hidden="false" on the click zones where the server writes "true".

const source = getClientRuntimeSource();

const ICON_ATTRIBUTES = [
  "play",
  "pause",
  "mute",
  "unmute",
  "fullscreen",
  "exit-fullscreen",
  "skip-backward",
  "skip-forward",
  "replay",
  "settings",
  "speed",
  "quality",
  "loading",
  "error",
  "play-fallback",
  "pause-fallback",
  "mute-fallback",
  "unmute-fallback",
  "fullscreen-fallback",
  "exit-fullscreen-fallback",
  "skip-backward-fallback",
  "skip-forward-fallback"
];

describe("client: the video shell carries what the server's shell carries", () => {
  it("writes every icon attribute the server writes", () => {
    for (const name of ICON_ATTRIBUTES) {
      expect(source, "data-rx-video-icon-" + name).toContain('data-rx-video-icon-' + name + '="');
    }
    const written = new Set(source.match(/data-rx-video-icon-[a-z-]+="/g) ?? []);
    expect(written.size, "the client must write the server's 22 icon attributes, not a subset").toBe(ICON_ATTRIBUTES.length);
  });

  it("resolves an icon from the iconSet prop before the built-in glyph, as the server does", () => {
    expect(source).toContain("props.iconSet");
    expect(source).toContain("readClientVideoIconSetEntry(");
    expect(source).toContain('readClientVideoIconSetEntry("skipBack", "skip-back")');
    expect(source).toContain('readClientVideoIconSetEntry("fullscreenExit", "fullscreen-exit")');
  });

  it("writes the speed-persistence pair the media runtime reads", () => {
    expect(source).toContain('data-rx-video-persist-speed="');
    expect(source).toContain('data-rx-video-persist-speed-key="');
  });

  it("renders the feedback element the runtime writes into, hidden from nothing and announced", () => {
    expect(source).toContain('data-rx-video-feedback');
    expect(source).toContain('aria-live="polite"');
  });

  it("hides the click zones from assistive technology, as the server does", () => {
    expect(source).toContain('data-rx-video-skip-overlay-zone aria-hidden="true"');
    expect(source).not.toContain('data-rx-video-skip-overlay-zone aria-hidden="false"');
  });

  it("keeps the configured props off the shell as attributes", () => {
    for (const name of ["iconSet", "iconSkipBackward", "iconSkipForward", "iconReplay", "iconSettings", "iconSpeed", "iconQuality", "iconLoading", "iconError", "persistSpeed", "persistSpeedKey"]) {
      expect(source, name + " must not fall through to the shell").toContain('name === "' + name + '"');
    }
  });
});
