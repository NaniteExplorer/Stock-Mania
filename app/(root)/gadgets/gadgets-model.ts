/** View model for the gadget register: formatting only; all maths is in src/domain/gadgets.ts. */
import { rupee, unknown, type FigureValue } from "@/core/format";
import type { Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";
import { GADGET_CATEGORIES, GADGET_CATEGORY_KEYS, type LifeBand } from "@/domain/gadgets";
import type { GadgetsView } from "@/app/gadgets.usecases";
import type { CategoryOption, GadgetDraft } from "./gadget-forms";

export const FUND_EXPLAINER = "Sinking fund: for each gadget in use, its replacement cost (price grown 5 % a year to the replace-by date) divided by the months left. Put this aside every month and the replacement is paid for when it is due. Gadgets already past their life show under Due now instead.";
export const LIFE_EXPLAINER = "Default lives: refrigerator 13 y, washing machine 10 y, microwave 9 y, AC 10 y (NAHB life-expectancy study); phone 4 y (2025 industry averages, 3.5–4.2 y); other categories are estimates. Change any gadget's life to match how you use it.";

const date = (d: CalendarDate) => `${d.day} ${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][d.month - 1]} ${d.year}`;
const years = (months: number) => (months % 12 === 0 ? String(months / 12) : (months / 12).toFixed(1));
const BAND: Record<LifeBand, { label: string; tone: "gain" | "warning" | "loss" | "neutral" }> = {
  OK: { label: "Healthy", tone: "gain" }, SOON: { label: "Replace soon", tone: "warning" }, DUE: { label: "Past its life", tone: "loss" }, OUT: { label: "Out of use", tone: "neutral" },
};

export function categoryOptions(): CategoryOption[] {
  return GADGET_CATEGORY_KEYS.map((k) => ({ value: k, label: GADGET_CATEGORIES[k].label, years: years(GADGET_CATEGORIES[k].months) }));
}

export function buildGadgetsView(v: GadgetsView, masked: boolean) {
  const m = (x: Money) => (masked ? "₹ ••••" : rupee(x, 0));
  const k = (x: Money): FigureValue => (masked ? unknown("Hidden while amounts are hidden.") : rupee(x, 0));
  const items = v.items.map(({ gadget: g, health: h }) => ({
    id: g.id,
    name: g.name,
    category: GADGET_CATEGORIES[g.category].label,
    active: g.status === "ACTIVE",
    band: BAND[h.band],
    bought: `${date(g.purchasedOn)} · ${m(g.price)}`,
    life: `${years(g.lifeMonths)} y · replace by ${date(h.replaceBy)}`,
    lifeUsed: Math.min(h.lifeUsedPct, 100),
    lifeUsedLabel: `${h.lifeUsedPct}% of life used`,
    monthsLeft: h.monthsLeft > 0 ? `${h.monthsLeft} months left` : g.status === "ACTIVE" ? "Due now" : g.status === "SOLD" ? `Sold ${g.retiredOn ? date(g.retiredOn) : ""}` : `Retired ${g.retiredOn ? date(g.retiredOn) : ""}`,
    totalCost: m(h.totalCost),
    costPerMonth: `${m(h.costPerMonth)}/month over ${h.monthsOwned} months`,
    accessories: m(h.accessories),
    repairs: m(h.repairs),
    replacementCost: m(h.replacementCost),
    setAside: h.setAsidePerMonth.isZero ? "—" : `${m(h.setAsidePerMonth)}/month`,
    warranty: h.inWarranty && g.warrantyUntil ? `In warranty to ${date(g.warrantyUntil)}` : null,
    advice: h.considerReplacing ? "Repairs now exceed half of a replacement and it is past half its life: replacing is likely the better buy." : null,
    note: g.note,
    purchasedOn: g.purchasedOn.toISO(),
    costs: g.costs.map((c) => ({ id: c.id, label: `${date(c.on)} · ${c.kind === "REPAIR" ? "Repair" : "Accessory"}${c.note ? ` · ${c.note}` : ""}`, amount: m(c.amount) })),
    draft: {
      id: g.id, name: g.name, category: g.category, purchasedOn: g.purchasedOn.toISO(), price: masked ? "" : g.price.toDecimalString(),
      lifeYears: years(g.lifeMonths), warrantyUntil: g.warrantyUntil?.toISO() ?? "", status: g.status, retiredOn: g.retiredOn?.toISO() ?? "",
      resale: masked ? "" : g.resale?.toDecimalString() ?? "", note: g.note ?? "",
    } satisfies GadgetDraft,
  }));
  return {
    masked,
    today: v.asOf.toISO(),
    empty: items.length === 0,
    fund: { perMonth: k(v.fund.perMonth), dueNow: k(v.fund.dueNow), next12: k(v.fund.next12Months), active: v.fund.activeCount, spent: k(v.fund.totalSpent), hasDue: v.fund.dueNow.isPositive },
    active: items.filter((i) => i.active).sort((a, b) => b.lifeUsed - a.lifeUsed),
    retired: items.filter((i) => !i.active),
  };
}
export type GadgetsScreenView = ReturnType<typeof buildGadgetsView>;
