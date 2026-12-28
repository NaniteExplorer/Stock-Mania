/**
 * Wallet category → ledger treatment.
 *
 * Spec: _architecture/requirements/earned-income-and-wallet-reclassification.md (D3).
 *
 * Wallet (BudgetBakers) tags every record with a category the owner picked, and the
 * sync appends it to the narration (`"<note> · <category>"`, or the bare category
 * when there is no note). Before this mapper every Wallet category the keyword
 * categoriser did not recognise fell to `Income:Uncategorized` /
 * `Expenses:Uncategorized` — so moving money between the owner's own accounts, a
 * friend paying back their share, and money handed on for the family all read as
 * income and spending.
 *
 * The mapper decides the *ledger treatment*, not the account id:
 *
 *   - own-money moves (self transfer, card bill, savings) → `Assets:Transfers in Transit`
 *     (the other owned account is not known, so it is parked, never spent);
 *   - money lent to / collected from friends → `Assets:Receivables` ("Money Owed to Me");
 *   - money passed through for family / the household → `Assets:Receivables` too —
 *     the existing receivable family-held already uses; no parallel account invented;
 *   - `Income` → `Income:Bonus` (falls back to `Income:Salary`) or `Income:Salary`,
 *     only when the note says so or is empty — a card payment mis-tagged "Income"
 *     stays uncategorised rather than becoming salary;
 *   - `Refunds` → `Income:Refunds` (contra-expense in the earned-income policy).
 *
 * Anything else is `UNMAPPED` and stays uncategorised: a guess would turn "we do not
 * know" into a confident wrong posting. Pure; no I/O.
 */

export type WalletLedgerTreatment =
  | "OWN_ACCOUNT_TRANSFER"
  | "FRIEND_RECEIVABLE"
  | "FAMILY_PASS_THROUGH"
  | "EARNED_INCOME"
  | "REFUND"
  | "UNMAPPED";

export interface WalletCategoryDecision {
  readonly treatment: WalletLedgerTreatment;
  /** Ledger account codes in preference order; the first that exists is used. Empty when unmapped. */
  readonly targetCodes: readonly string[];
  /** The Wallet category the decision was made on, as written. */
  readonly category: string | null;
  /** True when the target is a balance-sheet account (a transfer, not a category). */
  readonly balanceSheet: boolean;
  readonly because: string;
}

export interface WalletCategoryRule {
  readonly categories: readonly string[];
  readonly treatment: Exclude<WalletLedgerTreatment, "UNMAPPED" | "EARNED_INCOME">;
  readonly targetCodes: readonly string[];
}

export const TRANSFERS_IN_TRANSIT_CODE = "Assets:Transfers in Transit";
export const RECEIVABLES_CODE = "Assets:Receivables";

export const DEFAULT_WALLET_CATEGORY_RULES: readonly WalletCategoryRule[] = [
  {
    categories: ["Move within my account", "Credit Card payment", "Savings"],
    treatment: "OWN_ACCOUNT_TRANSFER",
    targetCodes: [TRANSFERS_IN_TRANSIT_CODE],
  },
  {
    categories: ["Split/Share with friends", "Loan", "Collections"],
    treatment: "FRIEND_RECEIVABLE",
    targetCodes: [RECEIVABLES_CODE],
  },
  {
    categories: ["Share within Family", "Share With papa", "Pay within family", "HouseHold"],
    treatment: "FAMILY_PASS_THROUGH",
    targetCodes: [RECEIVABLES_CODE],
  },
  { categories: ["Refunds"], treatment: "REFUND", targetCodes: ["Income:Refunds"] },
];

const INCOME_CATEGORY = "income";
const BONUS_NOTE = /\b(bonus|incentive)\b/i;
const SALARY_NOTE = /\b(salary|payout|payouts|arrear|arrears|arrier|leave|stipend|wages?)\b/i;
const SEPARATOR = " · ";

const normalise = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, " ");

export class WalletCategoryMapper {
  private readonly byCategory: ReadonlyMap<string, WalletCategoryRule>;

  constructor(rules: readonly WalletCategoryRule[] = DEFAULT_WALLET_CATEGORY_RULES) {
    const map = new Map<string, WalletCategoryRule>();
    for (const rule of rules) for (const category of rule.categories) map.set(normalise(category), rule);
    this.byCategory = map;
  }

  /** Whether `value` is a Wallet category this mapper knows (including `Income`). */
  isKnownCategory(value: string): boolean {
    const key = normalise(value);
    return key === INCOME_CATEGORY || this.byCategory.has(key);
  }

  /**
   * Splits a synced narration back into note and category. The category is the
   * text after the last `" · "`; a narration with no separator is taken as a bare
   * category only when it is one this mapper knows (otherwise it is a note).
   */
  parseNarration(narration: string): { note: string; category: string | null } {
    const text = narration.trim();
    const at = text.lastIndexOf(SEPARATOR);
    if (at >= 0) return { note: text.slice(0, at).trim(), category: text.slice(at + SEPARATOR.length).trim() || null };
    return this.isKnownCategory(text) ? { note: "", category: text } : { note: text, category: null };
  }

  /** Decision from Wallet's own category and the record's note. */
  map(input: { readonly category: string | null; readonly note: string }): WalletCategoryDecision {
    const category = input.category?.trim() || null;
    if (!category) return unmapped(null, "No Wallet category.");
    const key = normalise(category);
    if (key === INCOME_CATEGORY) return this.incomeDecision(category, input.note);
    const rule = this.byCategory.get(key);
    if (!rule) return unmapped(category, `Wallet category "${category}" has no ledger mapping.`);
    return {
      treatment: rule.treatment,
      targetCodes: rule.targetCodes,
      category,
      balanceSheet: rule.treatment !== "REFUND",
      because: `Wallet category "${category}" → ${describe(rule.treatment)}.`,
    };
  }

  /** Decision from a narration as stored on a synced transaction. */
  mapNarration(narration: string): WalletCategoryDecision {
    return this.map(this.parseNarration(narration));
  }

  private incomeDecision(category: string, note: string): WalletCategoryDecision {
    const text = note.trim();
    if (BONUS_NOTE.test(text)) {
      return { treatment: "EARNED_INCOME", targetCodes: ["Income:Bonus", "Income:Salary"], category, balanceSheet: false, because: "Wallet category \"Income\" with a bonus note → bonus." };
    }
    if (text === "" || SALARY_NOTE.test(text)) {
      return { treatment: "EARNED_INCOME", targetCodes: ["Income:Salary"], category, balanceSheet: false, because: "Wallet category \"Income\" → salary." };
    }
    return unmapped(category, "Wallet category \"Income\" on a note that does not read as pay; left for review.");
  }
}

function unmapped(category: string | null, because: string): WalletCategoryDecision {
  return { treatment: "UNMAPPED", targetCodes: [], category, balanceSheet: false, because };
}

function describe(treatment: WalletLedgerTreatment): string {
  switch (treatment) {
    case "OWN_ACCOUNT_TRANSFER": return "own-account transfer (parked in transit)";
    case "FRIEND_RECEIVABLE": return "money lent to / collected from friends (receivable)";
    case "FAMILY_PASS_THROUGH": return "money held or passed through for family (receivable)";
    case "EARNED_INCOME": return "earned income";
    case "REFUND": return "refund (contra-expense)";
    default: return "uncategorised";
  }
}
