/**
 * Reading a source file in a test is a platform claim. A Windows checkout writes CRLF, and every pattern that is anchored
 * to a line - `^ {2}publish:$`, `^ {2}(\w+): Ref<` - misses when the line still ends in a carriage return. Two suites have
 * already failed on Windows for that reason, and a `source.indexOf("\n}")` returns -1 there, which slices a superset of
 * the file instead of the block the test meant to read. Everything that reads lines goes through here.
 */

/** The lines of a file, whatever line ending the checkout gave it. */
export function sourceLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

export interface SourceBlock {
  /** The lines between the braces, without them. */
  lines: string[];
  /** The first line index after the block's closing brace, for a caller that wants to prove where it stopped. */
  nextLine: number;
}

/**
 * The body of a named declaration that opens with `{` on its own line and closes with `}` at column 0, which is how this
 * repository writes interfaces. Throws rather than returning an empty or oversized slice: a caller that gets a body back
 * knows it is the block, and a missing declaration is a broken test, not a passing one.
 */
export function sourceBlock(text: string, opener: string): SourceBlock {
  const lines = sourceLines(text);
  const start = lines.findIndex((line) => line.startsWith(opener));
  if (start < 0) {
    throw new Error(`No line starts with ${JSON.stringify(opener)}`);
  }
  const end = lines.findIndex((line, index) => index > start && line === "}");
  if (end < 0) {
    throw new Error(`The block opened by ${JSON.stringify(opener)} has no closing brace at column 0`);
  }
  return { lines: lines.slice(start + 1, end), nextLine: end + 1 };
}
