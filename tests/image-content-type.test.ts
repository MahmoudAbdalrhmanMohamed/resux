import { describe, expect, it } from "vitest";
import { contentTypeFromImageBytes } from "../src/media/imageContentType.js";

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const gif = Buffer.from("GIF89a....", "ascii");
const webp = Buffer.concat([Buffer.from("RIFF", "ascii"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBPVP8 ", "ascii")]);
const avif = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypavif", "ascii"), Buffer.from([0, 0, 0, 0])]);
const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>', "utf8");

describe("image response content type", () => {
  it("labels PNG bytes, which is what a resized SVG becomes", () => {
    expect(contentTypeFromImageBytes(png)).toBe("image/png");
  });

  it("labels the other formats the transform can emit", () => {
    expect(contentTypeFromImageBytes(jpeg)).toBe("image/jpeg");
    expect(contentTypeFromImageBytes(gif)).toBe("image/gif");
    expect(contentTypeFromImageBytes(webp)).toBe("image/webp");
    expect(contentTypeFromImageBytes(avif)).toBe("image/avif");
  });

  it("labels vector bytes as SVG", () => {
    expect(contentTypeFromImageBytes(svg)).toBe("image/svg+xml");
  });

  it("returns undefined when the bytes are not a recognised image", () => {
    expect(contentTypeFromImageBytes(Buffer.from("not an image", "utf8"))).toBeUndefined();
  });
});
