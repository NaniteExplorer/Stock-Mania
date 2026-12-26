/**
 * Finds money in on-screen text, for the hide-amounts toggle
 * (_architecture/requirements/quick-wins-privacy-badges-search.md).
 *
 * Works on text nodes in document order, because one figure is often several nodes:
 * React splits `₹{amount}`, and hero figures put the symbol and the unit in their own spans.
 */
export const AMOUNTS_COOKIE = "kosh-hide-amounts";

/** A slice of text node `index` to paint over. */
export interface MaskSpan {
  readonly index: number;
  readonly start: number;
  readonly end: number;
}

const UNIT = "(?:\\s?(?:Cr|L|K|k|M|B|crore|lakh)\\b)?";
const ONE = `\\d[\\d,]*(?:\\.\\d+)?${UNIT}`;
/** One figure, or a range written with the symbol once: ₹1,000–2,000. */
const NUMBER = `${ONE}(?:\\s?–\\s?${ONE})?`;
const AMOUNT = new RegExp(`(?:[₹$€£¥]|\\b(?:Rs\\.?|INR|USD))\\s?[-−+]?\\s?${NUMBER}`, "g");
/** A node that ends at the symbol: the number is in the next node. */
const OPEN = /(?:[₹$€£¥]|\b(?:Rs\.?|INR|USD))\s?[-−+]?\s?$/;
const LEADING = new RegExp(`^\\s?${NUMBER}`);
const LONE_UNIT = /^\s?(?:Cr|L|K|k|M|B)$/;

export function maskSpans(texts: readonly string[]): MaskSpan[] {
  const spans: MaskSpan[] = [];
  let expectNumber = false;
  let expectUnit = false;
  texts.forEach((text, index) => {
    if (text === "") return;
    let from = 0;
    if (expectUnit && LONE_UNIT.test(text)) {
      spans.push({ index, start: 0, end: text.length });
      expectUnit = false;
      return;
    }
    expectUnit = false;
    if (expectNumber) {
      const lead = LEADING.exec(text);
      if (lead) {
        spans.push({ index, start: 0, end: lead[0].length });
        from = lead[0].length;
        expectUnit = from === text.length;
      }
    }
    AMOUNT.lastIndex = from;
    for (let match = AMOUNT.exec(text); match; match = AMOUNT.exec(text)) {
      const end = match.index + match[0].length;
      spans.push({ index, start: match.index, end });
      expectUnit = end === text.length;
    }
    expectNumber = OPEN.test(text);
  });
  return spans;
}
