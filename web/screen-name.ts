/*! Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca). */
/**
 * The text on the two-row screens of the M490W and M470W (SHARED, MIC, SOURCE): a short flow name, and two lines with
 * whole words.
 *
 * Why: the SOURCE screen showed "WARD-BEC / K MASTER" (XTM.WBSps.ca#83). The flow label of the Tap is long
 * ("Ward-Beck Master Bus (Float32 5.1)"), and the screen is 2 × 8 characters. This file has no imports, so the
 * test (test/screen-name.test.mjs) runs it in Node.
 */

/**
 * Gives the short name of a flow for a small screen: no brand at the start, no format in brackets, no "FLOW" at the
 * end. The tooltip keeps the full label.
 *
 * Why: "MASTER BUS" fits the screen; "WARD-BECK MASTER BUS (FLOAT32 5.1)" does not.
 */
export function shortFlowName(label: string): string {
  const t = label
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/^(Ward-Beck|WBS)\s+/i, '')
    .replace(/\s+flow$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return t || label.trim();
}

/**
 * Gives `text` on two lines of max. `cols` characters. The words stay whole: the first line takes the words that
 * fit. A word longer than the line breaks after a hyphen in it when it can ("WARD-" / "BECK"), else it is cut. The
 * second line keeps the rest (it scrolls when its screen is selected).
 *
 * Why: the 2-row dot-name rule (words stay whole) on the screens of this rack.
 */
export function screenLines(text: string, cols: number): [string, string] {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= cols) return [t, ''];
  const space = t.lastIndexOf(' ', cols);
  if (space > 0) return [t.slice(0, space), t.slice(space + 1)];
  // The first word is longer than the line: break after its last hyphen that fits.
  const hyphen = t.lastIndexOf('-', cols - 1);
  if (hyphen > 0) return [t.slice(0, hyphen + 1), t.slice(hyphen + 1)];
  return [t.slice(0, cols), t.slice(cols)];
}
