import { describe, expect, it } from "vitest";
import { parseUserAgent } from "resuxjs/runtime";

// A device is one of phone, tablet or desktop. parseUserAgent is what $device.isMobile and useDevice() answer from, so
// a tablet read as a phone serves that project's phone layout to a tablet - and an Android tablet's user agent carries
// "Android" with no "Mobile" token, while an iPad's carries "Mobile". The tablet answer is decided first.

describe("parseUserAgent", () => {
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1";
  const IPAD = "Mozilla/5.0 (iPad; CPU OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1";
  const ANDROID_PHONE = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
  const ANDROID_TABLET = "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
  const DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

  it("reads a phone as mobile, its platform, and not a desktop", () => {
    expect(parseUserAgent(IPHONE)).toMatchObject({ isMobile: true, isTablet: false, isDesktop: false, isIos: true, isAndroid: false });
    expect(parseUserAgent(ANDROID_PHONE)).toMatchObject({ isMobile: true, isTablet: false, isDesktop: false, isIos: false, isAndroid: true });
  });

  it("reads a tablet as a tablet", () => {
    expect(parseUserAgent(IPAD)).toMatchObject({ isTablet: true, isDesktop: false, isIos: true });
    expect(parseUserAgent(ANDROID_TABLET)).toMatchObject({ isTablet: true, isDesktop: false, isAndroid: true });
  });

  it("reads a browser with no mobile token as a desktop, and no user agent as one too", () => {
    expect(parseUserAgent(DESKTOP)).toMatchObject({ isMobile: false, isTablet: false, isDesktop: true, isIos: false, isAndroid: false });
    expect(parseUserAgent("")).toMatchObject({ isMobile: false, isTablet: false, isDesktop: true });
    expect(parseUserAgent()).toMatchObject({ isDesktop: true });
  });
});
