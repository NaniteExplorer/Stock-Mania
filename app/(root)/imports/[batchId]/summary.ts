import { count } from "@/core/format";

/**
 * One sentence that splits the batch the way the owner thinks about it: what
 * went in, what was already there, what is waiting and what was skipped
 * (import-batch-reconciliation step 6). Pure, so the view-model spec covers it.
 */
export function batchSummary(input: {
  posted: number;
  recorded: number;
  toAdd: number;
  flagged: number;
  rejected: number;
  into: string | null;
}): string {
  const parts: string[] = [];
  if (input.posted > 0) parts.push(`${count(input.posted, input.posted === 1 ? "row" : "rows")} added`);
  if (input.recorded > 0) parts.push(`${count(input.recorded)} already in your transactions`);
  if (input.toAdd > 0) parts.push(`${count(input.toAdd)} waiting to be added`);
  if (input.flagged > 0) parts.push(`${count(input.flagged)} held as possible duplicates`);
  if (input.rejected > 0) parts.push(`${count(input.rejected)} skipped`);
  const lead = input.into ? `Into ${input.into}. ` : "";
  if (parts.length === 0) return `${lead}No rows were staged from this file.`;
  const tail = input.toAdd > 0 || input.flagged > 0
    ? " Confirm what is real, skip what you already have, then add the rest."
    : " Nothing is waiting.";
  return `${lead}${parts.join(" · ")}.${tail}`;
}
