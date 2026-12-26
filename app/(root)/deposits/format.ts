/**
 * Display helpers for /deposits (UI-consistency audit, workstream D): ISO dates and
 * unit counts as people read them. Pure string formatting; never used for arithmetic.
 */
const DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "5 Mar 2027" from "2027-03-05"; anything unparseable is returned unchanged. */
export function dayLabel(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? iso : DAY.format(date);
}

/** "1,234.5678 units" from a decimal string, keeping its precision (no float rounding). */
export function unitsLabel(decimal: string): string {
  const [whole, fraction] = decimal.split(".");
  const grouped = BigInt(whole.replace("-", "") || "0").toLocaleString("en-IN");
  const sign = whole.startsWith("-") ? "-" : "";
  const trimmed = fraction?.replace(/0+$/, "");
  return `${sign}${grouped}${trimmed ? `.${trimmed}` : ""} units`;
}

/** "7.1%" from a percent decimal string, trailing zeros trimmed. */
export function percentLabel(decimal: string): string {
  const [whole, fraction] = decimal.split(".");
  const trimmed = fraction?.slice(0, 4).replace(/0+$/, "");
  return `${whole}${trimmed ? `.${trimmed}` : ""}%`;
}
