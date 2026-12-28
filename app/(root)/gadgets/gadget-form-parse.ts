/** Form parsing for the gadget register: strings in, domain inputs out. No maths. */
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { GADGET_CATEGORIES, GADGET_COST_KINDS, GADGET_STATUSES, type GadgetCategory, type GadgetCostInput, type GadgetCostKind, type GadgetInput, type GadgetStatus } from "@/domain/gadgets";

type Parsed<T> = { ok: true; input: T } | { ok: false; fieldErrors: Record<string, string[]> };
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const INR = Currency.INR;

function date(v: string, field: string, errors: Record<string, string[]>): CalendarDate | null {
  if (!v) return null;
  try { return CalendarDate.parse(v); } catch { errors[field] = ["That date does not exist."]; return null; }
}
function rupees(v: string, field: string, errors: Record<string, string[]>): Money | null {
  if (!v) return null;
  try { return Money.fromRupees(v.replace(/,/g, ""), INR); } catch { errors[field] = ["Enter an amount like 15999 or 15999.50."]; return null; }
}

export function parseGadgetForm(f: FormData): Parsed<GadgetInput> {
  const errors: Record<string, string[]> = {};
  const category = str(f, "category") as GadgetCategory;
  if (!(category in GADGET_CATEGORIES)) errors.category = ["Pick a category."];
  const purchasedOn = date(str(f, "purchasedOn"), "purchasedOn", errors);
  if (!purchasedOn && !errors.purchasedOn) errors.purchasedOn = ["Add the purchase date."];
  const price = rupees(str(f, "price"), "price", errors);
  if (!price && !errors.price) errors.price = ["Add the price."];
  const years = str(f, "lifeYears");
  const lifeMonths = years ? Math.round(Number(years) * 12) : (GADGET_CATEGORIES[category]?.months ?? 0);
  if (!Number.isFinite(lifeMonths) || lifeMonths < 1) errors.lifeYears = ["Enter years, like 4 or 2.5."];
  const status = (str(f, "status") || "ACTIVE") as GadgetStatus;
  if (!GADGET_STATUSES.includes(status)) errors.status = ["Pick a status."];
  const name = str(f, "name");
  if (!name) errors.name = ["Name it, like Vivo T4."];
  const warrantyUntil = date(str(f, "warrantyUntil"), "warrantyUntil", errors);
  const retiredOn = date(str(f, "retiredOn"), "retiredOn", errors);
  const resale = rupees(str(f, "resale"), "resale", errors);
  if (Object.keys(errors).length > 0) return { ok: false, fieldErrors: errors };
  return { ok: true, input: { name, category, purchasedOn: purchasedOn!, price: price!, lifeMonths, warrantyUntil, status, retiredOn, resale, note: str(f, "note") || null } };
}

export function parseCostForm(f: FormData): Parsed<GadgetCostInput> {
  const errors: Record<string, string[]> = {};
  const kind = str(f, "kind") as GadgetCostKind;
  if (!GADGET_COST_KINDS.includes(kind)) errors.kind = ["Pick accessory or repair."];
  const on = date(str(f, "on"), "on", errors);
  if (!on && !errors.on) errors.on = ["Add the date."];
  const amount = rupees(str(f, "amount"), "amount", errors);
  if (!amount && !errors.amount) errors.amount = ["Add the amount."];
  if (Object.keys(errors).length > 0) return { ok: false, fieldErrors: errors };
  return { ok: true, input: { kind, on: on!, amount: amount!, note: str(f, "note") || null } };
}
