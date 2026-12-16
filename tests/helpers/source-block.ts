/**
 * Cuts a named block out of a source file and proves the cut ended where it was meant to.
 *
 * Two tests sliced a checked-out source file with `source.slice(start, source.indexOf("\n}", start))` and asserted
 * nothing about the end, so a slice that ran past the block - or to the end of the file - was indistinguishable from a
 * correct one wherever the property list came out the same. In the i18n test it does: the whole-file slice yields
 * exactly the two properties the test expects, so the test could not tell a correct slice from a wide one.
 *
 * Line endings are normalised first. Not because `"\n}"` misses CRLF - it does not, `"\r\n}"` contains it - but so the
 * returned text, and the exactness assertions the callers make about its last line, read the same on every checkout.
 *
 * The returned block ends with the closing brace, so a caller can assert that it does.
 */
export function extractSourceBlock(source: string, startMarker: string, endMarker = "\n}"): string {
  const text = source.replace(/\r\n/g, "\n");
  const start = text.indexOf(startMarker);
  if (start < 0) {
    throw new Error(`the source has no ${JSON.stringify(startMarker)}`);
  }
  const end = text.indexOf(endMarker, start + startMarker.length);
  if (end < 0) {
    throw new Error(`${JSON.stringify(startMarker)} has no ${JSON.stringify(endMarker)} to close it`);
  }
  return text.slice(start, end + endMarker.length);
}
