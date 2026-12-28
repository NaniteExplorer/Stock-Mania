/** Which horizon the reallocation dialog starts on, and whether a choice would change anything. */
import type { Horizon, HorizonChoice } from "@/domain/horizon";
import type { HorizonSource } from "@/app/investment-plans.usecases";

export class HorizonSelectionPolicy {
  static readonly MEANINGS: Readonly<Record<Horizon, { label: string; meaning: string }>> = {
    SHORT: { label: "Short", meaning: "Under 1 year · counted in Net and Total" },
    MID: { label: "Mid", meaning: "1–5 years · counted in Net and Total" },
    LONG: { label: "Long", meaning: "Retirement · counted in Total only" },
  };

  initial(horizon: Horizon | null): HorizonChoice {
    return horizon ?? "DEFAULT";
  }

  /** Confirm is allowed only when the choice changes the stored state. */
  changes(choice: HorizonChoice, current: { from: Horizon | null; source: HorizonSource }): boolean {
    if (choice === "DEFAULT") return current.source === "OWNER";
    return choice !== current.from;
  }
}
