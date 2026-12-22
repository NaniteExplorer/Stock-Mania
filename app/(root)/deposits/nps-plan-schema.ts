/**
 * NPS investment plan form → domain `NpsPlan` (plan step 5).
 *
 * The form speaks percent ("7.5"); the domain speaks integer basis points (750).
 * The conversion happens here, at the boundary, with string arithmetic so no float
 * ever touches a share. Business rules (sum 100, caps, Tier I target date) stay in
 * the domain `validateNpsPlan`; this only checks shape.
 */
import { CalendarDate } from "@/core/time";
import { DEFAULT_NPS_RETURNS_BPS, NPS_CHOICES, NPS_SUBSCRIBERS, type ClassBps, type NpsChoice, type NpsPlan, type NpsSubscriber } from "@/domain/nps-projection";
import { isRealIsoDate } from "./lifecycle-schema";

export const NPS_CLASSES = ["E", "C", "G", "A"] as const;
export type NpsClass = (typeof NPS_CLASSES)[number];

export const NPS_CLASS_LABEL: Record<NpsClass, string> = { E: "Equity (E)", C: "Corporate debt (C)", G: "Government securities (G)", A: "Alternatives (A)" };

/** Labels per the PFRDA circular. */
export const NPS_CHOICE_LABEL: Record<NpsChoice, string> = {
  ACTIVE: "Active choice",
  AUTO_LC75: "Auto choice — High (LC75)",
  AUTO_LC50: "Auto choice — Moderate (LC50)",
  AUTO_LC25: "Auto choice — Low (LC25)",
  BLC: "Auto choice — Aggressive (35E/55Y, BLC)",
};

export const NPS_SUBSCRIBER_LABEL: Record<NpsSubscriber, string> = { NON_GOVT: "Non-government", GOVT: "Government" };

/** "7.5" → 750; "" → null; anything else → undefined (invalid). At most two decimals. */
export function percentToBps(text: string): number | null | undefined {
  const v = text.trim().replace(/%$/, "").trim();
  if (v === "") return null;
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(v);
  if (!match) return undefined;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

/** 750 → "7.5" (for defaults and placeholders). */
export function bpsToPercent(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = String(bps % 100).padStart(2, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}

export type NpsPlanParse =
  | { ok: true; accountId: string; plan: NpsPlan | null }
  | { ok: false; message: string; fieldErrors: Record<string, string[]> };

const text = (data: Record<string, unknown>, key: string) => (typeof data[key] === "string" ? (data[key] as string) : "");

export function parseNpsPlanForm(data: Record<string, unknown>): NpsPlanParse {
  const accountId = text(data, "accountId");
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) return { ok: false, message: "This NPS account could not be identified. Reload and try again.", fieldErrors: {} };
  if (text(data, "clear") === "1") return { ok: true, accountId, plan: null };

  const errors: Record<string, string[]> = {};
  const choice = text(data, "choice") as NpsChoice;
  if (!NPS_CHOICES.includes(choice)) errors.choice = ["Choose an investment choice."];
  const subscriberRaw = text(data, "subscriber") || "NON_GOVT";
  const subscriber = subscriberRaw as NpsSubscriber;
  if (!NPS_SUBSCRIBERS.includes(subscriber)) errors.subscriber = ["Choose a subscriber type."];

  const classes = (prefix: string, required: boolean): ClassBps | null => {
    const out: Partial<Record<NpsClass, number>> = {};
    let blanks = 0;
    for (const c of NPS_CLASSES) {
      const bps = percentToBps(text(data, `${prefix}${c}`));
      if (bps === undefined) errors[`${prefix === "alloc" ? "allocation" : "returns"}.${c}`] = ["Enter a percentage like 10 or 7.5."];
      else if (bps === null) {
        blanks += 1;
        if (required) out[c] = 0;
      } else out[c] = bps;
    }
    if (!required && blanks === NPS_CLASSES.length) return null;
    return out as ClassBps;
  };

  const allocation = choice === "ACTIVE" ? classes("alloc", true) : null;
  // Returns: a blank class takes the default; all blank = null (the defaults).
  const returnsRaw = classes("ret", false);

  const target = text(data, "targetDate").trim();
  let targetDate: CalendarDate | null = null;
  if (target !== "") {
    if (!isRealIsoDate(target)) errors.targetDate = ["Enter a real date."];
    else targetDate = CalendarDate.parse(target);
  }

  if (Object.keys(errors).length > 0) return { ok: false, message: "Check the highlighted fields.", fieldErrors: errors };
  return { ok: true, accountId, plan: { choice, allocation, returns: withDefaultReturns(returnsRaw, DEFAULT_NPS_RETURNS_BPS), targetDate, subscriber } };
}

/** Fill blank return classes with the defaults so the domain gets a complete set. */
export function withDefaultReturns(returns: Partial<ClassBps> | null, defaults: ClassBps): ClassBps | null {
  if (!returns) return null;
  return { E: returns.E ?? defaults.E, C: returns.C ?? defaults.C, G: returns.G ?? defaults.G, A: returns.A ?? defaults.A };
}
