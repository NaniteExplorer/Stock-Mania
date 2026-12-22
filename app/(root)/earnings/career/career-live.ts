/** Client-side live figures for the revision form. Pure; amounts stay bigint Money. */
import { rupee } from "@/core/format";
import { Money } from "@/core/money";
import { COMPENSATION_CURRENCY, resolveInHand } from "@/domain/compensation";

/** Live form helper: the Unallocated amount and the in-hand gap, from raw rupee strings. */
export function liveFormFigures(values: Record<string, string>): { unallocated: string | null; derivedNet: string | null; gap: string | null } {
  const m = (s: string | undefined) => { try { return s && s.trim() ? Money.fromRupees(s.trim(), COMPENSATION_CURRENCY) : null; } catch { return null; } };
  const parts = Object.entries(values).filter(([k]) => k.startsWith("c_")).map(([, v]) => m(v)).filter((x): x is Money => x !== null);
  const grant = m(values.grantValue), years = Number(values.vestingYears);
  if (grant && Number.isInteger(years) && years >= 1 && years <= 10) parts.push(grant.dividedBy(BigInt(years), "HALF_EVEN"));
  const total = m(values.ctcTotal);
  const sum = parts.reduce((s, p) => s.plus(p), Money.zero(COMPENSATION_CURRENCY));
  const unallocated = total && parts.length > 0 && !total.equals(sum) ? rupee(total.minus(sum), 0) : null;
  const ih = resolveInHand({ gross: m(values.gross), employeePf: m(values.employeePf), professionalTax: m(values.professionalTax), tds: m(values.tds), otherDeductions: m(values.otherDeductions), net: m(values.net) });
  return { unallocated, derivedNet: ih.derived ? rupee(ih.derived, 0) : null, gap: ih.gap ? rupee(ih.gap, 0) : null };
}

