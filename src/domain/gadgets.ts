/**
 * Gadget lifecycle (lent-money-and-gadgets.md D-LG2, D-LG3): a register of gadgets and
 * appliances with their accessory and repair costs, an expected life, and the monthly
 * set-aside (sinking fund) that pays for the replacement by the time it is due.
 *
 * Independent of everything else: nothing here reads the ledger, Wallet, net worth or the
 * journal, and nothing there reads this. All money maths is integer (basis points).
 */
import { DomainError } from "@/core/kernel";
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";

export const GADGET_CURRENCY = Currency.INR;

/** Category → default expected life in months (D-LG2). Owner can override per gadget. */
export const GADGET_CATEGORIES = Object.freeze({
  PHONE: { label: "Phone", months: 48, basis: "Omdia 4.2 y (2025), SellCell 3.5 y" },
  LAPTOP_PC: { label: "Laptop / PC", months: 60, basis: "estimate" },
  TABLET: { label: "Tablet", months: 48, basis: "estimate" },
  MONITOR: { label: "Monitor", months: 84, basis: "estimate" },
  TV: { label: "TV", months: 96, basis: "estimate" },
  AUDIO: { label: "Earbuds / audio", months: 30, basis: "estimate" },
  WATCH: { label: "Watch / wearable", months: 36, basis: "estimate" },
  ACCESSORY: { label: "Keyboard / mouse / peripheral", months: 48, basis: "estimate" },
  FRIDGE: { label: "Refrigerator", months: 156, basis: "NAHB study, 13 y" },
  WASHING_MACHINE: { label: "Washing machine", months: 120, basis: "NAHB study, 10 y" },
  MICROWAVE: { label: "Microwave / oven", months: 108, basis: "NAHB study, 9 y" },
  AC: { label: "Air conditioner", months: 120, basis: "NAHB study, 10 y (room unit)" },
  AIR_COOLER: { label: "Air cooler", months: 96, basis: "estimate" },
  WATER_HEATER: { label: "Water heater / geyser", months: 120, basis: "estimate" },
  FAN: { label: "Fan", months: 120, basis: "estimate" },
  VACUUM: { label: "Vacuum cleaner", months: 72, basis: "estimate" },
  KITCHEN_SMALL: { label: "Small kitchen appliance", months: 60, basis: "estimate" },
  FURNITURE: { label: "Furniture / chair", months: 84, basis: "estimate" },
  OTHER: { label: "Other", months: 60, basis: "estimate" },
} as const);
export type GadgetCategory = keyof typeof GADGET_CATEGORIES;
export const GADGET_CATEGORY_KEYS = Object.keys(GADGET_CATEGORIES) as GadgetCategory[];

export const GADGET_STATUSES = ["ACTIVE", "RETIRED", "SOLD"] as const;
export type GadgetStatus = (typeof GADGET_STATUSES)[number];
export const GADGET_COST_KINDS = ["ACCESSORY", "REPAIR"] as const;
export type GadgetCostKind = (typeof GADGET_COST_KINDS)[number];

/** Replacement price inflation, basis points per year, compounded yearly (D-LG3). */
export const REPLACEMENT_INFLATION_BP = 500n;
export const GADGET_LIMITS = Object.freeze({ name: 80, note: 500, minMonths: 1, maxMonths: 600 });

export interface GadgetCost {
  readonly id: string;
  readonly kind: GadgetCostKind;
  readonly on: CalendarDate;
  readonly amount: Money;
  readonly note: string | null;
}

export interface GadgetInput {
  readonly name: string;
  readonly category: GadgetCategory;
  readonly purchasedOn: CalendarDate;
  readonly price: Money;
  readonly lifeMonths: number;
  readonly warrantyUntil: CalendarDate | null;
  readonly status: GadgetStatus;
  /** RETIRED/SOLD only: the day it left service. */
  readonly retiredOn: CalendarDate | null;
  /** SOLD only: what it fetched. */
  readonly resale: Money | null;
  readonly note: string | null;
}

export interface Gadget extends GadgetInput {
  readonly id: string;
  readonly costs: readonly GadgetCost[];
}

export interface GadgetCostInput {
  readonly kind: GadgetCostKind;
  readonly on: CalendarDate;
  readonly amount: Money;
  readonly note: string | null;
}

const refuse = (message: string): never => {
  throw new DomainError("GADGET_REFUSED", message);
};

function text(v: string | null, label: string, max: number, required: boolean): string | null {
  const t = v?.trim() ?? "";
  if (!t) return required ? refuse(`${label} is required.`) : null;
  if (t.length > max) refuse(`${label} is at most ${max} characters.`);
  return t;
}

export function validateGadget(input: GadgetInput, today: CalendarDate): GadgetInput {
  const name = text(input.name, "Name", GADGET_LIMITS.name, true)!;
  if (!(input.category in GADGET_CATEGORIES)) refuse("Pick a category.");
  if (input.purchasedOn.isAfter(today)) refuse("Purchase date cannot be in the future.");
  if (input.price.isNegative || input.price.isZero) refuse("Price must be more than zero.");
  if (!Number.isInteger(input.lifeMonths) || input.lifeMonths < GADGET_LIMITS.minMonths || input.lifeMonths > GADGET_LIMITS.maxMonths) refuse("Expected life must be 1 to 600 months.");
  if (input.warrantyUntil && input.warrantyUntil.isBefore(input.purchasedOn)) refuse("Warranty cannot end before the purchase date.");
  if (!GADGET_STATUSES.includes(input.status)) refuse("Pick a status.");
  let retiredOn = input.retiredOn;
  let resale = input.resale;
  if (input.status === "ACTIVE") { retiredOn = null; resale = null; }
  else {
    if (!retiredOn) refuse("Add the date it was retired or sold.");
    if (retiredOn!.isBefore(input.purchasedOn) || retiredOn!.isAfter(today)) refuse("Retired date must be between purchase and today.");
    if (input.status === "RETIRED") resale = null;
    if (resale && resale.isNegative) refuse("Resale cannot be negative.");
  }
  return Object.freeze({ ...input, name, retiredOn, resale, note: text(input.note, "Note", GADGET_LIMITS.note, false) });
}

export function validateGadgetCost(input: GadgetCostInput, purchasedOn: CalendarDate, today: CalendarDate): GadgetCostInput {
  if (!GADGET_COST_KINDS.includes(input.kind)) refuse("Pick accessory or repair.");
  if (input.on.isBefore(purchasedOn) || input.on.isAfter(today)) refuse("Date must be between purchase and today.");
  if (input.amount.isNegative || input.amount.isZero) refuse("Amount must be more than zero.");
  return Object.freeze({ ...input, note: text(input.note, "Note", GADGET_LIMITS.note, false) });
}

/* ─── Lifecycle maths ─────────────────────────────────────────────── */

/** Price grown at `bp`/year: whole years compounded, the leftover months linear. Integer only. */
export function inflate(price: Money, months: number, bp: bigint = REPLACEMENT_INFLATION_BP): Money {
  const scale = 1_000_000n;
  let f = scale;
  const m = Math.max(0, Math.trunc(months));
  for (let y = 0; y < Math.floor(m / 12); y++) f = (f * (10_000n + bp)) / 10_000n;
  f = (f * (120_000n + bp * BigInt(m % 12))) / 120_000n;
  return price.times(f).dividedBy(scale, "HALF_UP");
}

export type LifeBand = "OK" | "SOON" | "DUE" | "OUT";

export interface GadgetHealth {
  readonly accessories: Money;
  readonly repairs: Money;
  /** price + accessories + repairs − resale. */
  readonly totalCost: Money;
  readonly monthsOwned: number;
  readonly costPerMonth: Money;
  readonly replaceBy: CalendarDate;
  /** Whole percent of expected life used (may exceed 100). */
  readonly lifeUsedPct: number;
  readonly band: LifeBand;
  readonly monthsLeft: number;
  /** Price inflated to the replace-by date. */
  readonly replacementCost: Money;
  /** replacementCost ÷ monthsLeft while active and not yet due; zero otherwise. */
  readonly setAsidePerMonth: Money;
  readonly dueNow: boolean;
  readonly inWarranty: boolean;
  /** Repairs exceed half the replacement cost and more than half the life is used. */
  readonly considerReplacing: boolean;
}

export function gadgetHealth(g: Gadget, asOf: CalendarDate): GadgetHealth {
  const zero = Money.zero(GADGET_CURRENCY);
  const sum = (kind: GadgetCostKind) => g.costs.filter((c) => c.kind === kind).reduce((t, c) => t.plus(c.amount), zero);
  const accessories = sum("ACCESSORY");
  const repairs = sum("REPAIR");
  const active = g.status === "ACTIVE";
  const end = active ? asOf : g.retiredOn ?? asOf;
  const monthsOwned = Math.max(1, g.purchasedOn.monthsUntil(end));
  const totalCost = g.price.plus(accessories).plus(repairs).minus(g.resale ?? zero);
  const replaceBy = g.purchasedOn.plusMonths(g.lifeMonths);
  const lifeUsedPct = Math.floor((Math.max(0, g.purchasedOn.monthsUntil(end)) * 100) / g.lifeMonths);
  const monthsLeft = active ? asOf.monthsUntil(replaceBy) : 0;
  const replacementCost = inflate(g.price, g.lifeMonths);
  const dueNow = active && monthsLeft <= 0;
  const setAsidePerMonth = active && monthsLeft > 0 ? replacementCost.dividedBy(BigInt(monthsLeft), "HALF_UP") : zero;
  const band: LifeBand = !active ? "OUT" : lifeUsedPct >= 100 ? "DUE" : lifeUsedPct >= 75 ? "SOON" : "OK";
  return Object.freeze({
    accessories, repairs, totalCost, monthsOwned,
    costPerMonth: totalCost.dividedBy(BigInt(monthsOwned), "HALF_UP"),
    replaceBy, lifeUsedPct, band, monthsLeft, replacementCost, setAsidePerMonth, dueNow,
    inWarranty: active && g.warrantyUntil !== null && !g.warrantyUntil.isBefore(asOf),
    considerReplacing: active && lifeUsedPct >= 50 && repairs.times(2n).isGreaterThan(replacementCost),
  });
}

export interface GadgetFund {
  /** Sum of every active gadget's monthly set-aside. */
  readonly perMonth: Money;
  /** Replacement cost of active gadgets already past their replace-by date. */
  readonly dueNow: Money;
  /** Replacement cost falling due in the next 12 months (not yet due). */
  readonly next12Months: Money;
  readonly activeCount: number;
  readonly totalSpent: Money;
}

export function gadgetFund(gadgets: readonly Gadget[], asOf: CalendarDate): GadgetFund {
  const zero = Money.zero(GADGET_CURRENCY);
  let perMonth = zero, dueNow = zero, next12 = zero, spent = zero, active = 0;
  for (const g of gadgets) {
    const h = gadgetHealth(g, asOf);
    spent = spent.plus(h.totalCost);
    if (g.status !== "ACTIVE") continue;
    active++;
    perMonth = perMonth.plus(h.setAsidePerMonth);
    if (h.dueNow) dueNow = dueNow.plus(h.replacementCost);
    else if (h.monthsLeft <= 12) next12 = next12.plus(h.replacementCost);
  }
  return Object.freeze({ perMonth, dueNow, next12Months: next12, activeCount: active, totalSpent: spent });
}

/* ─── Ports ───────────────────────────────────────────────────────── */

export interface GadgetRepository {
  list(userId: { readonly value: string }): Promise<readonly Gadget[]>;
}

export interface GadgetWriter {
  create(userId: { readonly value: string }, input: GadgetInput): Promise<Gadget>;
  update(userId: { readonly value: string }, id: string, input: GadgetInput): Promise<Gadget>;
  remove(userId: { readonly value: string }, id: string): Promise<void>;
  addCost(userId: { readonly value: string }, gadgetId: string, input: GadgetCostInput): Promise<void>;
  removeCost(userId: { readonly value: string }, costId: string): Promise<void>;
}
