import { CATEGORIES } from "@/domain/insurance-catalog";
import type { InsurancePolicy } from "@/domain/insurance";
import type { Money } from "@/core/money";
import type { PolicyInitial } from "./add-policy-form";
import { OTHER_INSURER } from "./policy-form";

/** A saved policy as form text. Older policies without a category open as their kind's first category. */
export function initialOf(policy: InsurancePolicy): PolicyInitial {
  const amount = (m: Money | null) => m === null ? "" : m.toDecimalString();
  const steps = policy.premium.entries();
  const details: Record<string, string | readonly string[]> = {};
  for (const [key, value] of Object.entries(policy.details)) details[key] = Array.isArray(value) ? value.map(String) : String(value);
  return {
    id: policy.id,
    category: policy.category ?? categoryFor(policy.kind),
    insurerId: policy.insurerId ?? OTHER_INSURER,
    insurer: policy.insurer,
    insured: policy.insured,
    sumInsured: amount(policy.sumInsured),
    premium: amount(steps[steps.length - 1]?.amount ?? null),
    cadence: policy.premiumSchedule.cadence,
    currency: policy.currency.code,
    startsOn: policy.premiumSchedule.anchor.toISO(),
    endsOn: policy.endsOn?.toISO() ?? "",
    cancelNoticeDays: policy.premiumSchedule.cancelNotice === null ? "" : String(policy.premiumSchedule.cancelNotice),
    details,
  };
}

function categoryFor(kind: InsurancePolicy["kind"]): PolicyInitial["category"] {
  return CATEGORIES.find((c) => c.kind === kind)?.id ?? "OTHER";
}
