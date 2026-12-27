/**
 * Salary-cycle view models (P12-AC6..AC8, AC11). Pure, so masking, the signed "saved"
 * figure, unknown net worth and the labels are testable without rendering.
 *
 * Journal figures and book net worth sit side by side and are never summed (D-MJ11).
 */
import { compact, rupee, signed, unknown, type FigureValue } from "@/core/format";
import { Money } from "@/core/money";
import { CalendarDate, FinancialYear } from "@/core/time";
import type { CycleRow, NetWorthCell, SalaryCycleDetail, SalaryCyclesView } from "@/app/money-journal.usecases";
import type { WindowTotals } from "@/domain/salary-cycles";
import { barPercent, forWhomLabel, humanDate } from "../journal-model";
import { CATEGORY_LABELS, effectiveNet } from "@/domain/money-journal";
import { FUNDED_TAG, LENT_TAG, MAJOR_TAG, NORMAL_TAG, runningTotal, spendBreakdown, treatmentOf, type NormalSpend, type SpendGroupKey } from "@/domain/normal-spend";
import type { RangeTotal } from "@/app/money-journal.usecases";

export const MASK = "₹ ••••";
export const NW_LABEL = "Book net worth — from your accounts, not changed by journal records";
export const NW_BASIS = "As of the date, inclusive: the start figure includes that day's salary credit if it reached your account. Cost basis (book), not market value.";
export const SAVED_EXPLAINER = "Saved (journal) is journal income less journal spends. The change in book net worth is a different measure: the gap is market moves, everyday spending and money not in the journal. They are never added together.";
export const EMPTY_CYCLES = "Record a salary to start your first cycle";
export const CYCLES_NOT_IN_NET_WORTH = "Journal — not in net worth";
export const NORMAL_FORMULA = "Normal spend = book net worth the day before salary + earned money in + interest, dividends and gains + other book changes − major spends − book net worth at the cycle end";
export const NORMAL_EXPLAINER = `${NORMAL_FORMULA}. Bonus and other earnings count as money in, but only salary opens a cycle. Family support counts as normal; every other spend category is major. Tag an entry #${NORMAL_TAG} or #${MAJOR_TAG} to switch it, or #${FUNDED_TAG} when family paid for it. Household money (Wallet "HouseHold") is kept apart and left out. Money you lend and get back is tagged #${LENT_TAG} on both sides, so it is never spend or earnings. A spend linked to an asset you hold, or a loan repayment when the loan is in your accounts, changes nothing and is left out.`;
export const NEGATIVE_NOTE = "Does not add up: money came in that is not in the journal (it is usually spent in the next cycle), or an account balance is out of date. The running total and date-range figures even this out.";
export const RANGE_EXPLAINER = "Read from book net worth the day before the range starts and on its last day. Money that came in and went out inside the range cancels, so unlogged money from family that you spent is not counted as your spend.";
export const ROUGH_NOTE = "A rough guide: money that arrives in one cycle and is spent in the next makes one bar low and the next high.";

/** One fixed colour per group: colour follows the group, never its rank. Groups past the fifth share "Other". */
export type SpendSlot = "c1" | "c2" | "c3" | "c4" | "c5" | "other";
const SLOT_OF: Readonly<Record<SpendGroupKey, SpendSlot>> = {
  NORMAL: "c1", GADGETS: "c2", LIFESTYLE: "c3", HEALTH: "c4", FAMILY: "c5", EDUCATION: "other", ASSETS: "other", TAX_LOANS: "other",
};

/* ─── Range of the spend breakdown (D-NS4) ─────────────────────────── */

export type SpendRange =
  | { readonly kind: "all" }
  | { readonly kind: "fy"; readonly fy: FinancialYear }
  | { readonly kind: "custom"; readonly from: CalendarDate | null; readonly to: CalendarDate | null };

const one = (params: Record<string, string | string[] | undefined>, key: string) => (typeof params[key] === "string" ? (params[key] as string).trim() : "");
const date = (value: string): CalendarDate | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  try { return CalendarDate.parse(value); } catch { return null; }
};

/** Unknown or malformed values fall back to all time, so a stale link still opens. */
export function parseSpendRange(params: Record<string, string | string[] | undefined>): SpendRange {
  const range = one(params, "range");
  if (range.startsWith("fy-")) {
    try { return { kind: "fy", fy: FinancialYear.parse(range.slice(3)) }; } catch { return { kind: "all" }; }
  }
  if (range === "custom") {
    let from = date(one(params, "from"));
    let to = date(one(params, "to"));
    if (from && to && from.isAfter(to)) [from, to] = [to, from];
    return from || to ? { kind: "custom", from, to } : { kind: "all" };
  }
  return { kind: "all" };
}

export function rangeBounds(r: SpendRange): { from: CalendarDate | null; to: CalendarDate | null } {
  if (r.kind === "fy") return { from: r.fy.start, to: r.fy.end };
  if (r.kind === "custom") return { from: r.from, to: r.to };
  return { from: null, to: null };
}

export function rangeHref(r: SpendRange, masked: boolean): string {
  const p = new URLSearchParams();
  if (r.kind === "fy") p.set("range", `fy-${r.fy.label}`);
  if (r.kind === "custom") { p.set("range", "custom"); if (r.from) p.set("from", r.from.toISO()); if (r.to) p.set("to", r.to.toISO()); }
  if (masked) p.set("mask", "1");
  const q = p.toString();
  return `/earnings/journal/cycles${q ? `?${q}` : ""}#spend-breakdown`;
}

/** KPI cells take FigureValues only. */
const kpiMoney = (value: Money): FigureValue => (value.isNegative ? signed(value, { fractionDigits: 0 }) : rupee(value, 0));

/** A spend reads plain when positive and with U+2212 when it does not add up; never "+". */
const spendMoney = (value: Money, masked: boolean): string => (masked ? MASK : value.isNegative ? signed(value, { fractionDigits: 0 }) : rupee(value, 0));

function normalFigure(n: NormalSpend, masked: boolean): FigureValue | string {
  if (n.kind === "unknown") return unknown(n.reason);
  return spendMoney(n.value, masked);
}
function perDayFigure(n: NormalSpend, masked: boolean): FigureValue | string {
  if (n.kind === "unknown") return unknown(n.reason);
  return masked ? MASK : `${rupee(n.perDay, 0)}/day · ${rupee(n.perDay.times(30), 0)}/month`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** `1 Nov – 30 Nov 2026`, or with both years when the range crosses one. */
export function rangeLabel(start: CalendarDate, end: CalendarDate): string {
  const d = (x: CalendarDate) => `${x.day} ${MONTHS[x.month - 1]}`;
  return start.year === end.year ? `${d(start)} – ${d(end)} ${end.year}` : `${humanDate(start)} – ${humanDate(end)}`;
}

const money = (value: Money, masked: boolean): string => (masked ? MASK : rupee(value, 0));
const short = (value: Money, masked: boolean): string => (masked ? MASK : compact(value));
/** Signed with U+2212, never clamped. */
const signedMoney = (value: Money, masked: boolean): string => (masked ? MASK : value.isNegative ? signed(value, { fractionDigits: 0 }) : value.isZero ? rupee(value, 0) : signed(value, { fractionDigits: 0 }));

/** Masked mode hides net worth as well (OD4); unknown keeps its reason either way. */
export function nwFigure(cell: NetWorthCell, masked: boolean): FigureValue | string {
  if (cell.kind === "unknown") return unknown(cell.reason);
  return masked ? MASK : rupee(cell.value, 0);
}

/** ΔNW only when both ends are known; otherwise unknown with the reason. Never mixed with journal figures. */
export function nwDelta(start: NetWorthCell, end: NetWorthCell, masked: boolean): FigureValue | string {
  if (start.kind === "unknown") return unknown(start.reason);
  if (end.kind === "unknown") return unknown(end.reason);
  return signedMoney(end.value.minus(start.value), masked);
}

function familyShare(t: WindowTotals): string {
  if (t.familyPermille === null) return "No spends";
  return `${(t.familyPermille / 10).toFixed(1)}%`;
}

function chips(row: CycleRow): { label: string; tone: "info" | "warning" }[] {
  const out: { label: string; tone: "info" | "warning" }[] = [];
  if (row.cycle.open) out.push({ label: "Open", tone: "info" });
  if (row.cycle.long) out.push({ label: "Long", tone: "warning" });
  return out;
}

export function buildCyclesList(v: SalaryCyclesView, masked: boolean, range: SpendRange = { kind: "all" }) {
  const recent = v.rows.slice(0, 12);
  const current = v.rows.find((r) => r.cycle.open) ?? null;
  const normalMax = recent.reduce((m, r) => (r.normal.kind === "known" && r.normal.value.isGreaterThan(m) ? r.normal.value : m), Money.zero());
  const picked = v.totals.range;
  const breakdown = picked ? spendBreakdown(picked.input, picked.normal) : null;
  const slicesOf = breakdown?.slices ?? [];
  const fys = [...new Set(v.rows.map((r) => FinancialYear.containing(r.cycle.start).label))].slice(0, 4);
  let at = 0;
  const GAP = slicesOf.length > 1 ? 0.6 : 0;
  const max = recent.reduce((m, r) => [r.cycle.income, r.cycle.spent].reduce((a, b) => (b.isGreaterThan(a) ? b : a), m), Money.zero());
  return {
    asOf: v.asOf.toISO(),
    masked,
    hasEntries: v.hasEntries,
    hasCycles: v.rows.length > 0,
    registerUnavailable: v.registerUnavailable,
    partial: v.rows.some((r) => r.nwStart.kind === "unknown" || r.nwEnd.kind === "unknown"),
    cycles: v.rows.map((row) => {
      const c = row.cycle;
      return {
        key: c.key,
        eyebrow: `Cycle · ${rangeLabel(c.start, c.end)} · ${c.days} ${c.days === 1 ? "day" : "days"}`,
        chips: chips(row),
        longNote: c.long ? `Long cycle — ${c.days} days, a salary may be unrecorded.` : null,
        saved: signedMoney(c.saved, masked),
        income: money(c.income, masked),
        spent: money(c.spent, masked),
        familyShare: masked ? MASK : familyShare(c),
        nwStart: nwFigure(row.nwStart, masked),
        nwEnd: nwFigure(row.nwEnd, masked),
        employers: c.employers.join(", "),
        normal: normalFigure(row.normal, masked),
        perDay: perDayFigure(row.normal, masked),
        negative: row.normal.kind === "known" && row.normal.negative,
      };
    }),
    // KPI figures are FigureValues: masked mode shows a dash with the reason (the KPI cell takes no plain strings).
    kpis: (() => {
      const hidden = unknown("Hidden while amounts are hidden.");
      const fig = (t: RangeTotal | null): FigureValue => {
        if (t === null) return unknown("Needs a salary cycle with book net worth at both ends.");
        if (t.normal.kind === "unknown") return unknown(t.normal.reason);
        return masked ? hidden : kpiMoney(t.normal.value);
      };
      const detail = (t: RangeTotal | null): string => {
        if (t === null || t.normal.kind === "unknown") return "";
        const days = t.normal.value.isNegative ? "" : ` · ${masked ? MASK : `${rupee(t.normal.perDay.times(30), 0)}/month (${rupee(t.normal.perDay, 0)}/day)`}`;
        return `${rangeLabel(t.from, t.to)}${days}`;
      };
      const cur = current === null ? unknown("No cycle is running.") : current.normal.kind === "unknown" ? unknown(current.normal.reason) : masked ? hidden : kpiMoney(current.normal.value);
      const life = v.totals.lifetime;
      return {
        lifetimeLabel: life ? `Normal spend since ${humanDate(life.from)}` : "Normal spend, all time",
        lifetime: fig(life),
        lifetimeDetail: detail(life),
        fyLabel: `Normal spend, FY ${FinancialYear.containing(v.asOf).label}`,
        fy: fig(v.totals.fy),
        fyDetail: detail(v.totals.fy),
        current: cur,
        currentDetail: current === null ? "" : `So far, ${current.cycle.days} ${current.cycle.days === 1 ? "day" : "days"} into the cycle`,
      };
    })(),
    // Running total, oldest → newest: the main chart. Hidden amounts hide the line too.
    running: (() => {
      if (masked) return null;
      const points = runningTotal([...v.rows].reverse().map((r) => ({ cycle: r.cycle, normal: r.normal })));
      if (points.length < 2) return null;
      const hi = points.reduce((m, p) => (p.total.isGreaterThan(m) ? p.total : m), Money.zero());
      const lo = points.reduce((m, p) => (m.isGreaterThan(p.total) ? p.total : m), Money.zero());
      const span = hi.minus(lo);
      const y = (m: Money) => (span.isZero ? 50 : 100 - barPercent(m.minus(lo), span));
      return {
        from: humanDate(v.rows.find((r) => r.cycle.key === points[0].key)!.cycle.start),
        points: points.map((p, i) => ({
          key: p.key,
          x: (i / (points.length - 1)) * 100,
          y: y(p.total),
          label: humanDate(p.end),
          text: spendMoney(p.total, false),
        })),
        top: short(hi, false),
        last: spendMoney(points[points.length - 1].total, false),
      };
    })(),
    // Normal spend per cycle, oldest → newest. Unknown or negative cycles show no bar and say why in the table.
    normalChart: masked ? [] : [...recent].reverse().map((r) => ({
      key: r.cycle.key,
      label: `${r.cycle.start.day} ${MONTHS[r.cycle.start.month - 1]} ${String(r.cycle.start.year).slice(2)}`,
      bar: r.normal.kind === "known" && !r.normal.negative ? barPercent(r.normal.value, normalMax) : 0,
      text: r.normal.kind === "known" ? (r.normal.negative ? "Does not add up" : short(r.normal.value, false)) : "—",
      reason: r.normal.kind === "unknown" ? r.normal.reason : r.normal.negative ? NEGATIVE_NOTE : null,
      perDay: r.normal.kind === "known" && !r.normal.negative ? `${rupee(r.normal.perDay, 0)}/day · ${rupee(r.normal.perDay.times(30), 0)}/month` : "—",
      open: r.cycle.open,
    })),
    breakdown: {
      range,
      presets: [
        { label: "All time", href: rangeHref({ kind: "all" }, masked), current: range.kind === "all" },
        ...fys.map((label) => ({ label: `FY ${label}`, href: rangeHref({ kind: "fy", fy: FinancialYear.parse(label) }, masked), current: range.kind === "fy" && range.fy.label === label })),
      ],
      customFrom: range.kind === "custom" && range.from ? range.from.toISO() : "",
      customTo: range.kind === "custom" && range.to ? range.to.toISO() : "",
      title: range.kind === "all" ? "All time" : range.kind === "fy" ? `FY ${range.fy.label}` : `${range.from ? humanDate(range.from) : "Start"} – ${range.to ? humanDate(range.to) : "today"}`,
      span: picked ? `${rangeLabel(picked.from, picked.to)}${picked.clamped ? " · moved to fit between your first salary and today" : ""}` : "",
      total: breakdown ? money(breakdown.total, masked) : MASK,
      normal: picked ? normalFigure(picked.normal, masked) : unknown("Needs a salary cycle with book net worth at both ends."),
      perMonth: picked && picked.normal.kind === "known" && !picked.normal.negative
        ? (masked ? MASK : `${rupee(picked.normal.perDay.times(30), 0)} a month (${rupee(picked.normal.perDay, 0)}/day × 30)`) : null,
      empty: slicesOf.length === 0,
      normalLeftOut: breakdown?.normalLeftOut ?? true,
      neutral: breakdown && !breakdown.neutral.isZero ? money(breakdown.neutral, masked) : null,
      funded: breakdown && !breakdown.funded.isZero ? money(breakdown.funded, masked) : null,
      lent: breakdown && !(breakdown.lentOut.isZero && breakdown.lentBack.isZero) ? { out: money(breakdown.lentOut, masked), back: money(breakdown.lentBack, masked) } : null,
      slices: slicesOf.map((sl) => {
        const share = barPercent(sl.amount, breakdown!.total);
        const arc = { start: at, length: Math.max(share - GAP, 0.2) };
        at += share;
        return { key: sl.key, label: sl.label, slot: SLOT_OF[sl.key], amount: money(sl.amount, masked), share: masked ? MASK : `${share.toFixed(1)}%`, count: sl.count, arc: masked ? null : arc };
      }),
    },
    // Paired columns, oldest → newest, last 12 cycles. Display only; the table holds the figures.
    chart: masked ? [] : [...recent].reverse().map((r) => ({
      key: r.cycle.key,
      label: `${r.cycle.start.day} ${MONTHS[r.cycle.start.month - 1]} ${String(r.cycle.start.year).slice(2)}`,
      income: barPercent(r.cycle.income, max),
      spent: barPercent(r.cycle.spent, max),
      incomeText: short(r.cycle.income, false),
      spentText: short(r.cycle.spent, false),
    })),
    before: v.beforeFirstSalary === null ? null : {
      count: v.beforeFirstSalary.entries.length,
      until: humanDate(v.beforeFirstSalary.end),
      income: money(v.beforeFirstSalary.income, masked),
      spent: money(v.beforeFirstSalary.spent, masked),
    },
  };
}

export type CyclesListView = ReturnType<typeof buildCyclesList>;

export function buildCycleDetail(d: SalaryCycleDetail, masked: boolean) {
  const { cycle: c, nwStart, nwEnd, register, normal } = d.row;
  const iso = (x: CalendarDate) => x.toISO();
  return {
    key: c.key,
    masked,
    title: `Cycle ${rangeLabel(c.start, c.end)}`,
    eyebrow: `${c.days} ${c.days === 1 ? "day" : "days"}${c.employers.length > 0 ? ` · ${c.employers.join(", ")}` : ""}`,
    chips: chips(d.row),
    longNote: c.long ? `Long cycle — ${c.days} days, a salary may be unrecorded.` : null,
    figures: {
      salary: money(c.salaryIncome, masked),
      otherEarnings: money(c.otherEarnings, masked),
      income: money(c.income, masked),
      otherMoneyIn: c.otherMoneyIn.isZero ? null : money(c.otherMoneyIn, masked),
      spent: money(c.spent, masked),
      saved: signedMoney(c.saved, masked),
      nwStart: nwFigure(nwStart, masked),
      nwEnd: nwFigure(nwEnd, masked),
      nwDelta: nwDelta(nwStart, nwEnd, masked),
      normal: normalFigure(normal, masked),
      perDay: perDayFigure(normal, masked),
    },
    negative: normal.kind === "known" && normal.negative,
    open: c.open,
    // How normal spend is worked out, line by line; each line signed as it enters the sum.
    working: normal.kind === "unknown" ? null : [
      { key: "before", label: "Book net worth the day before salary", amount: money(normal.parts.nwBefore, masked) },
      { key: "earned", label: "+ Earned money in (journal)", amount: money(normal.parts.earned, masked) },
      { key: "income", label: "+ Interest, dividends and gains (accounts)", amount: signedMoney(normal.parts.investmentIncome, masked) },
      { key: "book", label: "+ Other book changes (opening balances, adjustments)", amount: signedMoney(normal.parts.otherBookChanges, masked) },
      ...(normal.parts.lentBack.isZero ? [] : [{ key: "lentBack", label: "+ Loans paid back to you (#lent)", amount: money(normal.parts.lentBack, masked) }]),
      ...(normal.parts.household.isZero ? [] : [{ key: "household", label: "± Household money in Wallet (left out)", amount: signedMoney(normal.parts.household, masked) }]),
      { key: "major", label: "− Major spends (journal)", amount: money(normal.parts.majorSpends, masked) },
      ...(normal.parts.lentOut.isZero ? [] : [{ key: "lentOut", label: "− Money you lent (#lent)", amount: money(normal.parts.lentOut, masked) }]),
      { key: "end", label: `− Book net worth on ${humanDate(c.end)}`, amount: money(normal.parts.nwEnd, masked) },
      { key: "normal", label: "= Normal spend", amount: spendMoney(normal.value, masked) },
    ],
    partial: nwStart.kind === "unknown" || nwEnd.kind === "unknown",
    byWhom: c.byWhom.map((w) => ({ key: w.key, label: w.label, amount: money(w.total, masked), share: masked ? MASK : `${barPercent(w.total, c.spent).toFixed(1)}%`, bar: masked ? 0 : barPercent(w.total, c.spent), count: w.count })),
    byCategory: c.byCategory.map((k) => ({ key: k.category, label: k.label, amount: money(k.total, masked), share: masked ? MASK : `${barPercent(k.total, c.spent).toFixed(1)}%`, bar: masked ? 0 : barPercent(k.total, c.spent), count: k.count })),
    entries: c.entries.map((e) => ({
      id: e.id,
      on: humanDate(e.occurredOn),
      iso: e.occurredOn.toISO(),
      title: e.title,
      category: CATEGORY_LABELS[e.category],
      forWhom: forWhomLabel(e),
      direction: e.direction,
      amount: masked ? MASK : e.direction === "IN" ? signed(effectiveNet(e), { fractionDigits: 0 }) : signed(e.gross.negated(), { fractionDigits: 0 }),
      hint: d.registerHints.has(e.id) ? "Possible duplicate of a family register record" : null,
      countsAs: e.direction === "OUT" ? (() => {
        const t = treatmentOf(e, d.hasLedgerLoans, d.carriedAssets);
        return { label: t.treatment === "MAJOR" ? "Major" : t.treatment === "NORMAL" ? "Normal" : t.treatment === "FUNDED" ? "Paid by family" : t.treatment === "LENT" ? "Lent" : "Neutral", reason: t.reason };
      })() : null,
    })),
    register: register === null ? null : {
      text: `Family register (posted to your accounts): ${money(register.total, masked)}, ${register.count} ${register.count === 1 ? "record" : "records"}`,
      href: `/family?from=${iso(register.from)}&to=${iso(register.to)}${masked ? "&mask=1" : ""}`,
      count: register.count,
    },
    registerUnavailable: d.registerUnavailable,
    previousHref: d.previousKey ? `/earnings/journal/cycles/${d.previousKey}${masked ? "?mask=1" : ""}` : null,
    nextHref: d.nextKey ? `/earnings/journal/cycles/${d.nextKey}${masked ? "?mask=1" : ""}` : null,
  };
}

export type CycleDetailView = ReturnType<typeof buildCycleDetail>;
