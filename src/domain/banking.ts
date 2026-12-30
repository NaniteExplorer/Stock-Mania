/**
 * Banking policy: what a statement row *means*.
 *
 * Four decisions live here, and all four are pure functions of their inputs —
 * no clock, no database, no network. That is deliberate and it is the property
 * the plan asks to be tested: "the same statement re-imported next month
 * categorises identically" is only provable if nothing about *when* it runs can
 * change the answer.
 *
 *   1. {@link normalizeNarration} — bank narrations are identifiers, not prose.
 *   2. {@link Categoriser} — keyword rules, never AI. Explicitly.
 *   3. {@link DuplicateMatcher} — Actual's three-pass reconciler, ported.
 *   4. {@link BudgetLedger} — Actual's four envelope formulas, exactly.
 *
 * Parsing lives in `infra/statements.ts` (file formats); orchestration and
 * persistence live in `app/banking.usecases.ts`. This file is the middle: the
 * part with the opinions, kept testable without a database.
 */

import { UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { Count, Days, Ordinal, SortKey } from "@/core/units";
import { CalendarDate } from "@/core/time";
import { AccountCode, AccountId } from "@/domain/accounts";

/* ═══ Narration normalisation ═════════════════════════════════════════ */

/**
 * Reduces a bank narration to comparable tokens.
 *
 * Ported from v1 unchanged, because it is right: `UPI/DR/402938471/ZEPTO/HDFC` and
 * `UPI-ZEPTO-INDIA-402938999` are the same merchant, and the reference numbers are
 * exactly what makes them look different. Stripping the reference *before*
 * matching is what makes a keyword rule portable across banks — and it is why the
 * matcher and the categoriser must both use this function rather than each
 * normalising its own way.
 */
export function normalizeNarration(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\b(?:utr|rrn|ref(?:erence)?|txn|transaction)\s*(?:no|id)?\s*[:#-]?\s*[a-z0-9-]{6,}\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Whether a normalised needle occurs in a normalised haystack.
 *
 * Short needles are matched as whole tokens and longer ones as substrings. That
 * asymmetry is load-bearing: `"rd"` (recurring deposit) as a substring matches
 * "hardware", while `"electr"` as a whole token matches nothing — banks spell it
 * `electricity`, `electrcty` and `ELECTR` in the same file.
 */
export function narrationHas(haystack: string, ...needles: readonly string[]): boolean {
  return needles.some((needle) => {
    const normalised = normalizeNarration(needle);
    if (normalised === "") return false;
    return normalised.length <= 4
      ? ` ${haystack} `.includes(` ${normalised} `)
      : haystack.includes(normalised);
  });
}

/* ═══ Categorisation ══════════════════════════════════════════════════ */

export type MatchType = "CONTAINS" | "STARTS_WITH" | "EXACT" | "REGEX";
export type RuleScope = "ANY" | "DEBIT" | "CREDIT";
export type RowDirection = "DEBIT" | "CREDIT";

/**
 * What the categoriser decided *about the shape of the movement*, separate from
 * which account it lands in.
 *
 * `TRANSFER` is the one that matters: money moving to the user's own account, or a
 * credit-card bill being paid, is not spending, and counting it as spending is the
 * single most common way a personal-finance app reports a wrong monthly total.
 */
export type MovementIntent = "SPEND" | "RECEIPT" | "TRANSFER" | "INVESTMENT";

export type CategorySource = "USER_RULE" | "SELF_PAYEE" | "STRUCTURAL" | "BUILT_IN" | "FALLBACK";

/** A user-maintained rule, as stored in `category_rules`. */
export interface KeywordRule {
  readonly id: string;
  readonly pattern: string;
  readonly matchType: MatchType;
  /** The INCOME or EXPENSE account a match posts to. */
  readonly accountId: AccountId;
  readonly appliesTo: RuleScope;
  readonly priority: SortKey;
  readonly isEnabled: boolean;
}

export interface CategorisationInput {
  readonly description: string;
  readonly reference: string | null;
  readonly direction: RowDirection;
}

export interface Categorisation {
  readonly intent: MovementIntent;
  readonly source: CategorySource;
  /** Null when the intent is `TRANSFER` (the other side is an account, not a category). */
  readonly accountId: AccountId | null;
  /** Which rule fired, so a wrong category is traceable to the rule that caused it. */
  readonly ruleId: string | null;
  /** Human-readable reason, shown on the import review screen. */
  readonly because: string;
}

/**
 * Built-in keyword defaults, keyed by account **code** rather than by an id.
 *
 * Codes, because these are shipped constants and ids are per user. Resolution is
 * best-effort: a user who renamed or closed `Expenses:Food:Groceries` simply loses
 * the built-in grocery rule rather than having the import fail, and their own
 * rules are unaffected.
 *
 * Carried over from v1's `KEYWORD_MAP`, including the short Indian-UPI purpose
 * tokens (`vegeta`, `guguni`, `cwdr`) that look like noise and are not: they are
 * what the narration actually contains.
 */
export const BUILT_IN_KEYWORDS: readonly { code: string; scope: RuleScope; keywords: readonly string[] }[] = [
  {
    code: "Expenses:Food:Groceries",
    scope: "DEBIT",
    keywords: ["bigbasket", "blinkit", "zepto", "grofers", "dmart", "reliance fresh", "supermarket", "kirana", "grocery", "grocer", "vegeta", "vegetable", "tomato", "onion", "potato", "ginger", "adrak", "coriand", "corian", "cabbag", "capcic", "banana", "guava", "fruit", "atta", "sugar", "dhaniy", "moong", "paneer", "butter", "milk", "eggs", "meat", "prawn", "fish"],
  },
  {
    code: "Expenses:Food:Eating Out",
    scope: "DEBIT",
    keywords: ["swiggy", "zomato", "dominos", "mcdonald", "starbucks", "kfc", "restaurant", "cafe", "eatery", "bakery", "sweets", "mishti", "dosa", "idli", "biryan", "biriyani", "snack", "snacks", "chai", "coffee", "mocha", "gupch", "chaat", "cake", "pastri", "pastry", "juice", "chicken", "mutton", "lunch", "dinner", "breakf", "pizza", "burger", "waffle", "browni", "khaja", "bhoga", "kurkur", "peanut", "thumbs", "pepsi", "soda", "drink", "mineral", "dahi", "guguni", "food"],
  },
  {
    code: "Expenses:Transport:Fuel",
    scope: "DEBIT",
    keywords: ["indian oil", "hpcl", "bharat petroleum", "fuel", "petrol", "diesel", "service station"],
  },
  {
    code: "Expenses:Transport:Cabs",
    scope: "DEBIT",
    keywords: ["uber", "ola", "rapido", "cab", "taxi", "auto"],
  },
  {
    code: "Expenses:Transport:Public",
    scope: "DEBIT",
    keywords: ["irctc", "metro", "railway", "railways", "train", "e ticket", "osrtc", "bus fa", "bus ti"],
  },
  {
    code: "Expenses:Transport:Vehicle",
    scope: "DEBIT",
    keywords: ["fastag", "toll", "parkin", "scooty", "activa", "bike r", "bike p", "bike t", "bike w", "car fa", "car re"],
  },
  {
    code: "Expenses:Utilities:Electricity",
    scope: "DEBIT",
    keywords: ["electricity", "electr", "tpcodl", "bescom"],
  },
  {
    code: "Expenses:Utilities:Gas",
    scope: "DEBIT",
    keywords: ["gas cylinder", "hp gas", "indane", "bharatgas", "bharat gas", "lpg", "gas bill"],
  },
  { code: "Expenses:Utilities:Water", scope: "DEBIT", keywords: ["water bill"] },
  {
    code: "Expenses:Utilities:Internet",
    scope: "DEBIT",
    keywords: ["broadband", "act fibernet", "wifi", "internet bill", "bsnl"],
  },
  {
    code: "Expenses:Utilities:Mobile",
    scope: "DEBIT",
    keywords: ["jio recharge", "airtel", "vodafone", "recharge", "postpaid", "prepaid", "mobile recharge", "mobile bill", "phone bill", "dth", "tata play", "tataplay", "d2h", "sun direct"],
  },
  {
    code: "Expenses:Housing:Rent",
    scope: "DEBIT",
    keywords: ["rent", "nobroker", "landlord", "lease", "pg rent"],
  },
  {
    code: "Expenses:Housing:Maintenance",
    scope: "DEBIT",
    keywords: ["society maint", "maintenance society", "municipal", "property tax", "bbps", "bharat billpay", "billpay"],
  },
  {
    code: "Expenses:Household Help",
    scope: "DEBIT",
    keywords: ["maid", "housemaid", "house help", "domestic help", "cook salary", "dhobi", "laundry", "iron cloth", "urban company", "urbanclap"],
  },
  {
    code: "Expenses:Shopping",
    scope: "DEBIT",
    keywords: ["amazon", "flipkart", "myntra", "ajio", "nykaa", "nyka", "meesho", "tatacliq", "zudio", "mall", "cashify", "cosmetic", "slipper", "umbrella", "blanke", "print", "xerox", "statio", "notebo", "fashnear", "cred store"],
  },
  {
    code: "Expenses:Shopping:Electronics",
    scope: "DEBIT",
    keywords: ["camera", "speake", "oppo", "mobile phone"],
  },
  {
    code: "Expenses:Shopping:Home",
    scope: "DEBIT",
    keywords: ["furniture", "mattress", "utensil", "bartan", "bucket", "detergent", "surf excel", "harpic", "lizol", "phenyl", "broom", "cleaning", "pest control", "plumber", "electrician", "carpenter", "home need", "homeneed", "household"],
  },
  {
    code: "Expenses:Entertainment:Subscriptions",
    scope: "DEBIT",
    keywords: ["netflix", "spotify", "hotstar", "prime video", "youtube premium", "disney"],
  },
  {
    code: "Expenses:Entertainment",
    scope: "DEBIT",
    keywords: ["bookmyshow", "pvr", "inox", "movie", "resort", "retreat"],
  },
  {
    code: "Expenses:Health:Medical",
    scope: "DEBIT",
    keywords: ["pharmacy", "apollo", "1mg", "pharmeasy", "hospital", "clinic", "diagnostic", "medical", "practo", "medicine", "tablet"],
  },
  { code: "Expenses:Health:Fitness", scope: "DEBIT", keywords: ["gym", "fitness", "cult fit", "cultfit"] },
  {
    code: "Expenses:Education",
    scope: "DEBIT",
    keywords: ["udemy", "coursera", "unacademy", "byju", "school fee", "college", "tuition", "course", "kiit"],
  },
  { code: "Expenses:Personal", scope: "DEBIT", keywords: ["salon", "soap", "shampoo", "tooth"] },
  { code: "Expenses:Insurance", scope: "DEBIT", keywords: ["insurance", "policy premium", "lic ", "premium paid"] },
  {
    code: "Expenses:Fees:Bank",
    scope: "DEBIT",
    keywords: ["annual maintenance", "convenience fee", "mandate", "penalty", "charge", "amc"],
  },
  { code: "Expenses:Fees:Interest", scope: "DEBIT", keywords: ["interest debit", "finance charge"] },
  { code: "Expenses:Taxes:Income Tax", scope: "DEBIT", keywords: ["income tax", "tds", "advance tax"] },
  { code: "Income:Salary", scope: "CREDIT", keywords: ["salary", "sal cr", "payroll"] },
  {
    code: "Income:Investing:Interest",
    scope: "CREDIT",
    keywords: ["interest credit", "int pd", "int.pd", "interest earned"],
  },
  { code: "Income:Investing:Dividends", scope: "CREDIT", keywords: ["dividend", "div payout"] },
  { code: "Income:Refunds", scope: "CREDIT", keywords: ["cashback", "refund", "reversal", "food claim", "claim"] },
];

/**
 * Structural markers: narrations that describe the *kind* of movement rather than
 * a merchant, and therefore decide the intent before any keyword is consulted.
 */
const INVESTMENT_MARKERS = [
  "groww", "indstocks", "ind stocks", "indmoney", "ind money", "zerodha", "upstox", "kite",
  "coindcx", "coin dcx", "safegold", "safe gold", "iccl", "icicl", "nextbillion", "finzoom",
  "nsdl", "cdsl", "mutual fund", "sip", "elss", "nps", "ppf", "ippf", "axisppf", "epf",
  "smallcase", "paytm money", "kuvera", "etmoney", "et money", "mbb rd", "recurring dep",
];

const CARD_PAYMENT_MARKERS = [
  "creditcard payment", "credit card payment", "cred club", "dreamplug", "sbi card",
  "bill desk", "billdesk", "cc payment", "card bill",
];

/** A bank narration can identify a payment, but cannot prove the card balance. */
export function isCardPaymentNarration(
  description: string,
  reference: string | null = null,
): boolean {
  return narrationHas(
    normalizeNarration(`${description} ${reference ?? ""}`),
    ...CARD_PAYMENT_MARKERS,
  );
}

const TRANSFER_MARKERS = [
  "fund transfer", "fund trf", "a c transfer", "account transfer", "inter account",
  "own account", "trfr to", "trf to r",
];

const SELF_MARKERS = ["self transfer", "self loa", "monthly self", "toward self", "self t"];

export interface CategoriserContext {
  /** The user's rules, in any order — the categoriser sorts them itself. */
  readonly rules: readonly KeywordRule[];
  /** Account numbers, UPI handles or names belonging to the user or their family. */
  readonly selfPayees: readonly string[];
  /** `code → id` for the user's chart, used to resolve the built-in defaults. */
  readonly accountIdByCode: ReadonlyMap<string, AccountId>;
  /** Where an unmatched debit and credit go — `Expenses:Uncategorized` and friends. */
  readonly fallbackExpenseId: AccountId | null;
  readonly fallbackIncomeId: AccountId | null;
  /**
   * Where a card payment and a platform investment go when the narration does not
   * name the account.
   *
   * Their absence was the whole of a real dead end. The categoriser would
   * correctly read 41 rows as credit-card bill payments and 46 as money into an
   * investment platform, then return every one with `accountId: null` — 96 rows to
   * place by hand in an app whose chart already ships exactly one obvious
   * destination for each. Spending and income have had a fallback since Phase 2;
   * these two not having one was an asymmetry rather than a policy.
   *
   * Deliberately only these two. A card payment means the card, and money into a
   * platform means the investments account — both are the account, not a guess at
   * it. A *self transfer* is different: `SmartReviewImport` can often read the real
   * destination out of the narration ("NEFT to SBI Savings"), and a default here
   * would pre-empt that with something worse. So those stay null on purpose.
   */
  readonly fallbackCardId: AccountId | null;
  readonly fallbackInvestmentId: AccountId | null;
}

/**
 * Assigns a category to a statement row, by keyword.
 *
 * **No AI, ever, on this path.** Not a cost decision: an import must produce the
 * same answer in December that it produced in August, or a re-import silently
 * rewrites last month's budget report. A model that is updated between the two
 * runs cannot promise that, and a per-row API call also ships the user's spending
 * to a third party. Every rule here is a string the user can read, edit and
 * predict.
 */
export class Categoriser {
  categorise(input: CategorisationInput, context: CategoriserContext): Categorisation {
    const haystack = normalizeNarration(`${input.description} ${input.reference ?? ""}`);

    // 1. The user's own rules win outright, including over self-payee detection:
    // if they wrote a rule for a narration, they have already told us what it is.
    const userMatch = this.matchUserRules(haystack, input, context);
    if (userMatch) return userMatch;

    // 2. The user's own money moving between their own accounts.
    const self = this.matchSelf(haystack, context);
    if (self) return self;

    // 3. Structural intent: investing, card settlement, an explicit transfer.
    const structural = this.matchStructural(haystack, input, context);
    if (structural) return structural;

    // 4. Shipped defaults.
    const builtIn = this.matchBuiltIn(haystack, input, context);
    if (builtIn) return builtIn;

    // 5. Uncategorised, which is a real answer and not a failure: it is what the
    // review screen filters on, and what tells the user which rule to write next.
    return {
      intent: input.direction === "DEBIT" ? "SPEND" : "RECEIPT",
      source: "FALLBACK",
      accountId: input.direction === "DEBIT" ? context.fallbackExpenseId : context.fallbackIncomeId,
      ruleId: null,
      because: "No rule matched this narration.",
    };
  }

  /**
   * The rule ordering, in one place because determinism depends on it.
   *
   * Priority first (the user's explicit ordering), then longer patterns before
   * shorter ones so `"hdfc credit card"` beats `"hdfc"`, then rule id as the final
   * tie-break. Without that last clause two equal-priority, equal-length rules
   * would resolve by array order — which is whatever the database returned that
   * day, and the one thing a re-import must not depend on.
   */
  private ordered(rules: readonly KeywordRule[]): readonly KeywordRule[] {
    return [...rules]
      .filter((rule) => rule.isEnabled)
      .sort(
        (a, b) =>
          b.priority - a.priority ||
          b.pattern.length - a.pattern.length ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
  }

  private matchUserRules(
    haystack: string,
    input: CategorisationInput,
    context: CategoriserContext,
  ): Categorisation | null {
    for (const rule of this.ordered(context.rules)) {
      if (rule.appliesTo !== "ANY" && rule.appliesTo !== input.direction) continue;
      if (!Categoriser.patternMatches(rule, haystack, input)) continue;
      return {
        intent: input.direction === "DEBIT" ? "SPEND" : "RECEIPT",
        source: "USER_RULE",
        accountId: rule.accountId,
        ruleId: rule.id,
        because: `Your rule "${rule.pattern}" (${rule.matchType.toLowerCase()}) matched.`,
      };
    }
    return null;
  }

  /**
   * `REGEX` is matched against the **raw** description, everything else against the
   * normalised narration.
   *
   * A user writing a regex is targeting the literal narration they can see on the
   * statement, punctuation included; silently feeding it the normalised form would
   * make `UPI/DR/` unmatchable and the rule look broken. An invalid regex is
   * treated as no match rather than thrown — one bad rule must not fail an import
   * of 300 rows.
   */
  private static patternMatches(
    rule: KeywordRule,
    haystack: string,
    input: CategorisationInput,
  ): boolean {
    if (rule.matchType === "REGEX") {
      try {
        return new RegExp(rule.pattern, "i").test(input.description);
      } catch {
        return false;
      }
    }
    const needle = normalizeNarration(rule.pattern);
    if (needle === "") return false;
    switch (rule.matchType) {
      case "EXACT":
        return haystack === needle;
      case "STARTS_WITH":
        return haystack.startsWith(needle);
      case "CONTAINS":
        return narrationHas(haystack, rule.pattern);
    }
  }

  private matchSelf(haystack: string, context: CategoriserContext): Categorisation | null {
    const payees = context.selfPayees
      .map((payee) => normalizeNarration(payee))
      .filter((payee) => payee.length >= 3);

    const hit = payees.find((payee) => haystack.includes(payee));
    if (hit) {
      return {
        intent: "TRANSFER",
        source: "SELF_PAYEE",
        accountId: null,
        ruleId: null,
        because: `"${hit}" is on your own-payee list, so this is your money moving, not spending.`,
      };
    }
    if (narrationHas(haystack, ...SELF_MARKERS)) {
      return {
        intent: "TRANSFER",
        source: "SELF_PAYEE",
        accountId: null,
        ruleId: null,
        because: "The narration describes a self transfer.",
      };
    }
    return null;
  }

  private matchStructural(
    haystack: string,
    input: CategorisationInput,
    context: CategoriserContext,
  ): Categorisation | null {
    if (input.direction === "DEBIT" && narrationHas(haystack, ...INVESTMENT_MARKERS)) {
      if (!context.fallbackInvestmentId) {
        return {
          intent: "SPEND",
          source: "FALLBACK",
          accountId: context.fallbackExpenseId,
          ruleId: null,
          because:
            "The bank proves money left, but no investment account or holding is evidenced; treated as uncategorized spending until you link one.",
        };
      }
      return {
        intent: "INVESTMENT",
        source: "STRUCTURAL",
        accountId: context.fallbackInvestmentId,
        ruleId: null,
        because: context.fallbackInvestmentId
          ? "Money moving into an investment platform is not spending — held under Assets:Investments until you say which holding it bought."
          : "Money moving into an investment platform is not spending.",
      };
    }
    if (isCardPaymentNarration(input.description, input.reference)) {
      if (!context.fallbackCardId) {
        return {
          intent: input.direction === "DEBIT" ? "SPEND" : "RECEIPT",
          source: "FALLBACK",
          accountId:
            input.direction === "DEBIT" ? context.fallbackExpenseId : context.fallbackIncomeId,
          ruleId: null,
          because:
            "The bank proves this movement, but no card statement balance is evidenced; categorized as uncategorized cash flow until you link the card.",
        };
      }
      return {
        intent: "TRANSFER",
        source: "STRUCTURAL",
        accountId: context.fallbackCardId,
        ruleId: null,
        because: context.fallbackCardId
          ? "Settling a card bill is a transfer — the spending was already on the card, so this pays the card down rather than counting twice."
          : "Settling a card bill is a transfer — the spending was already recorded on the card.",
      };
    }
    if (narrationHas(haystack, ...TRANSFER_MARKERS)) {
      return {
        intent: "TRANSFER",
        source: "STRUCTURAL",
        accountId: null,
        ruleId: null,
        because: "The narration describes an account-to-account movement.",
      };
    }
    return null;
  }

  private matchBuiltIn(
    haystack: string,
    input: CategorisationInput,
    context: CategoriserContext,
  ): Categorisation | null {
    for (const group of BUILT_IN_KEYWORDS) {
      if (group.scope !== "ANY" && group.scope !== input.direction) continue;
      const accountId = context.accountIdByCode.get(group.code);
      // The user renamed or closed this category; their chart is the authority.
      if (!accountId) continue;
      if (!narrationHas(haystack, ...group.keywords)) continue;
      return {
        intent: input.direction === "DEBIT" ? "SPEND" : "RECEIPT",
        source: "BUILT_IN",
        accountId,
        ruleId: null,
        because: `A built-in keyword for ${group.code} matched.`,
      };
    }
    return null;
  }

  /**
   * The built-in defaults as editable rules, for seeding a new user.
   *
   * Offered rather than applied: a rule row the user can see and change is
   * strictly better than shipped behaviour they cannot, and it is the only way
   * "why was this categorised as groceries?" has an answer they can act on.
   */
  static seedRules(accountIdByCode: ReadonlyMap<string, AccountId>): readonly Omit<KeywordRule, "id">[] {
    return BUILT_IN_KEYWORDS.flatMap((group) => {
      const accountId = accountIdByCode.get(group.code);
      if (!accountId) return [];
      return group.keywords.map((keyword) => ({
        pattern: keyword,
        matchType: "CONTAINS" as MatchType,
        accountId,
        appliesTo: group.scope,
        // Below any rule the user writes by hand, which defaults to 0.
        priority: SortKey(-100),
        isEnabled: true,
      }));
    });
  }

  /** Validates a code before it is stored, so a broken regex is rejected at entry. */
  static validatePattern(pattern: string, matchType: MatchType): string | null {
    if (pattern.trim() === "") return "A rule needs a pattern.";
    if (matchType !== "REGEX") {
      return normalizeNarration(pattern) === ""
        ? "That pattern normalises to nothing, so it would match every row."
        : null;
    }
    try {
      new RegExp(pattern, "i");
      return null;
    } catch (error) {
      return `Not a valid regular expression: ${(error as Error).message}`;
    }
  }
}

/** Sanity-checks the shipped table against the shipped chart at test time. */
export function builtInCodes(): readonly string[] {
  return BUILT_IN_KEYWORDS.map((group) => group.code);
}

/** Parses the codes, so a typo in the table is a test failure and not a dead rule. */
export function builtInAccountCodes(): readonly AccountCode[] {
  return builtInCodes().map((code) => AccountCode.parse(code));
}

/* ═══ Statement input (port shape) ════════════════════════════════════ */

/**
 * One movement as a statement reports it, from the account holder's side.
 *
 * Declared here rather than imported from `infra/statements.ts` because a use
 * case may not know about infra — `tests/layout.spec.ts` enforces that arrow, and
 * it is the right arrow: the *shape* of a bank movement is domain vocabulary,
 * while which delimiter a bank exported it with is not. Infrastructure's
 * `toBankingStatement` validates source positions as Ordinal when raw parser
 * output enters this port; it preserves amounts and source row numbering.
 */
export interface StatementMovement {
  readonly rowIndex: Ordinal;
  readonly date: CalendarDate;
  readonly description: string;
  readonly reference: string | null;
  /**
   * The bank's own id for this movement, when the file carries one and proved it
   * to be per-transaction. Only this may drive the matcher's exact pass; a
   * `reference` that repeats within a statement is a stamp, not an id.
   */
  readonly externalId: string | null;
  readonly amount: Money;
  readonly direction: RowDirection;
  readonly balanceAfter: Money | null;
  readonly occurrence: Ordinal;
  readonly raw: string;
  /**
   * Set by a source that knows the row is the owner's own money moving (e.g. a
   * paired Wallet transfer). `accountId` is the known other account, or null
   * when it is not linked — the pipeline then parks it in Transfers in Transit.
   */
  readonly counterpart?: { readonly accountId: AccountId | null } | null;
  /**
   * Set by a source that knows the row's income/expense category (Wallet's own
   * category through `WalletCategoryMapper`). Proposed at staging ahead of the
   * keyword categoriser; ignored when `counterpart` is set.
   */
  readonly classification?: { readonly accountId: AccountId; readonly because: string } | null;
}

export interface StatementInput {
  readonly rows: readonly StatementMovement[];
  readonly problems: readonly { readonly rowIndex: Ordinal; readonly reason: string; readonly raw: string }[];
}

/* ═══ Pull sources ═══════════════════════════════════════════════════ */

/**
 * A source that is pulled rather than uploaded (Wallet). It is one more
 * strategy beside the file readers and feeds the SAME staging → categorise →
 * post pipeline; it never posts by itself.
 *
 * A `mutable` source can edit and delete what it sent before, so it declares
 * the `externalIdPrefix` its rows carry and, per run, which previously posted
 * transactions to remove (deleted at the source, or about to be re-posted
 * because they were edited). Removal goes through the audited tombstone path.
 */
export interface PullSourceCapabilities {
  readonly mutable: boolean;
  readonly externalIdPrefix: string;
}

export interface PullSourceBatch {
  readonly accountId: AccountId;
  readonly label: string;
  readonly statement: StatementInput;
}

export interface PullSourceRun {
  readonly capabilities: PullSourceCapabilities;
  /** Removed before staging; `externalId` lets a refused removal drop its re-post. */
  readonly remove: readonly { readonly transactionId: string; readonly externalId: string }[];
  readonly batches: readonly PullSourceBatch[];
}

/** Live source-posted transactions, for a mutable source's diff. */
export interface SourceEntryQuery {
  findLiveByExternalIdPrefix(
    userId: UserId,
    prefix: string,
  ): Promise<{ transactionId: string; externalId: string; fingerprint: string | null }[]>;
}

/* ═══ Duplicate matching ══════════════════════════════════════════════ */

/** An incoming row, reduced to what matching needs. */
export interface MatchableRow {
  /** Stable identity of the row within the import — its `import_rows` id. */
  readonly key: string;
  readonly date: CalendarDate;
  readonly amount: Money;
  readonly direction: RowDirection;
  /** The bank's own id for the movement, when the format carries one (OFX `FITID`). */
  readonly externalId: string | null;
  /**
   * A transaction a user rule pinned this row to. Pass 1 acts on it, which is what
   * makes a rule outrank both the id and the fuzzy passes.
   */
  readonly ruleMatchedTransactionId?: string | null;
}

/** An existing ledger transaction the row might duplicate. */
export interface MatchTarget {
  readonly transactionId: string;
  readonly date: CalendarDate;
  readonly amount: Money;
  readonly direction: RowDirection;
  readonly externalId: string | null;
}

export interface MatchOutcome {
  readonly key: string;
  readonly matchedTransactionId: string | null;
  /** Which sweep claimed it: 1 rules, 2 external id, 3 fuzzy. */
  readonly pass: Ordinal | null;
  readonly because: string;
}

export interface MatcherOptions {
  /** How far either side of the row's date a fuzzy match may reach. */
  readonly windowDays?: Days;
  /**
   * When the bank supplies ids, an id mismatch is decisive.
   *
   * With `strictIdChecking` on, a row carrying an external id will not fuzzy-match
   * a transaction that carries a *different* one: same amount, same day, two
   * different bank references means two different movements, and merging them
   * loses one. Off, the fuzzy pass ignores ids entirely — which is what a CSV with
   * no ids needs.
   */
  readonly strictIdChecking?: boolean;
}

/**
 * Actual Budget's three-pass reconciler, ported.
 *
 * The shape is the part worth copying exactly, and it is not obvious:
 *
 *   - **Three complete sweeps, not three tries per row.** Every row gets its pass-2
 *     chance before any row gets its pass-3 chance. Per-row would let the first row
 *     in the file fuzzy-claim a transaction that a later row matches exactly by id.
 *   - **One shared `matched` set across all three passes.** A ledger transaction can
 *     absorb at most one incoming row, which is what stops two identical ₹40 rows
 *     from both matching the single ₹40 transaction already recorded.
 *   - **Fuzzy candidates ordered by date distance, then by id.** Nearest date wins;
 *     the id tie-break makes the choice reproducible when two candidates sit the
 *     same number of days away, and reproducibility is the whole point of running
 *     an import twice.
 */
export class DuplicateMatcher {
  private readonly windowDays: Days;
  private readonly strictIdChecking: boolean;

  constructor(options: MatcherOptions = {}) {
    this.windowDays = options.windowDays ?? Days(7);
    this.strictIdChecking = options.strictIdChecking ?? true;
  }

  match(rows: readonly MatchableRow[], targets: readonly MatchTarget[]): readonly MatchOutcome[] {
    const claimed = new Set<string>();
    const outcomes = new Map<string, MatchOutcome>();
    const byId = new Map<string, MatchTarget>();
    for (const target of targets) {
      if (target.externalId) byId.set(target.externalId, target);
    }
    const targetsById = new Map(targets.map((target) => [target.transactionId, target]));

    /* Pass 1 — a rule already said which transaction this is. */
    for (const row of rows) {
      const pinned = row.ruleMatchedTransactionId;
      if (!pinned) continue;
      if (claimed.has(pinned) || !targetsById.has(pinned)) continue;
      claimed.add(pinned);
      outcomes.set(row.key, {
        key: row.key,
        matchedTransactionId: pinned,
        pass: Ordinal(1),
        because: "A rule pinned this row to an existing transaction.",
      });
    }

    /* Pass 2 — the bank's own id, which is exact when present. */
    for (const row of rows) {
      if (outcomes.has(row.key) || !row.externalId) continue;
      const target = byId.get(row.externalId);
      if (!target || claimed.has(target.transactionId)) continue;
      /*
       * An id match still has to agree about the money. The same reference on two
       * different amounts means the reference was never an id - a terminal number
       * or a branch stamp - and this pass has no date window and no amount test of
       * its own to catch it. Cheap, and it costs nothing when the id is real.
       */
      if (target.direction !== row.direction || !target.amount.equals(row.amount)) continue;
      claimed.add(target.transactionId);
      outcomes.set(row.key, {
        key: row.key,
        matchedTransactionId: target.transactionId,
        pass: Ordinal(2),
        because: `Same bank reference (${row.externalId}) as an existing transaction.`,
      });
    }

    /* Pass 3 — same amount and direction, within the date window. */
    for (const row of rows) {
      if (outcomes.has(row.key)) continue;
      const candidate = this.nearestCandidate(row, targets, claimed);
      if (!candidate) continue;
      claimed.add(candidate.transactionId);
      const distance = Math.abs(row.date.daysUntil(candidate.date));
      outcomes.set(row.key, {
        key: row.key,
        matchedTransactionId: candidate.transactionId,
        pass: Ordinal(3),
        because:
          distance === 0
            ? `Same amount and date as an existing transaction.`
            : `Same amount, ${distance} day${distance === 1 ? "" : "s"} from an existing transaction.`,
      });
    }

    return rows.map(
      (row) =>
        outcomes.get(row.key) ?? {
          key: row.key,
          matchedTransactionId: null,
          pass: null,
          because: "No existing transaction looks like this row.",
        },
    );
  }

  private nearestCandidate(
    row: MatchableRow,
    targets: readonly MatchTarget[],
    claimed: ReadonlySet<string>,
  ): MatchTarget | null {
    const eligible = targets.filter((target) => {
      if (claimed.has(target.transactionId)) return false;
      if (target.direction !== row.direction) return false;
      if (target.amount.currency.code !== row.amount.currency.code) return false;
      if (!target.amount.equals(row.amount)) return false;
      if (Math.abs(row.date.daysUntil(target.date)) > this.windowDays) return false;
      // `strictIdChecking`: two different bank references are two different
      // movements, however alike they look.
      if (this.strictIdChecking && row.externalId && target.externalId) {
        return row.externalId === target.externalId;
      }
      return true;
    });

    if (eligible.length === 0) return null;
    return [...eligible].sort((a, b) => {
      const byDistance =
        Math.abs(row.date.daysUntil(a.date)) - Math.abs(row.date.daysUntil(b.date));
      if (byDistance !== 0) return byDistance;
      return a.transactionId < b.transactionId ? -1 : a.transactionId > b.transactionId ? 1 : 0;
    })[0];
  }
}

/**
 * The fingerprint stored on an imported transaction.
 *
 * Deliberately *not* the matcher's job: the matcher answers "is this the same
 * movement as one I already have?", which is fuzzy, while the fingerprint answers
 * "is this the same *row of the same file*?", which must be exact — it is what the
 * unique index enforces. `occurrence` is in the key because two identical rows in
 * one statement are two real transactions.
 */
export function fingerprintOf(input: {
  accountId: AccountId;
  date: CalendarDate;
  amount: Money;
  direction: RowDirection;
  description: string;
  occurrence: Ordinal;
}): string {
  return [
    input.accountId.value,
    input.date.toISO(),
    input.amount.minor.toString(),
    input.amount.currency.code,
    input.direction,
    normalizeNarration(input.description),
    String(input.occurrence),
  ].join("|");
}

/* ═══ Import batch reconciliation (import-batch-reconciliation D1/D3) ═══ */

/** The fingerprint a staged row would post under in `accountId`. */
export function stagedRowFingerprint(accountId: AccountId, row: StagedRow): string {
  return fingerprintOf({
    accountId,
    date: row.date,
    amount: row.amount,
    direction: row.direction,
    description: row.description,
    occurrence: row.occurrence,
  });
}

/**
 * A staged row recognised as already in the ledger: `MATCHED` with pass 0 (the
 * fingerprint itself, the strongest claim, never a guess) linked to a live
 * transaction. Distinct from "looks familiar" (`MATCHED`, passes 1-3), which is
 * a suggestion the owner decides (D1: no new status, no migration).
 */
export function isRecognisedDuplicate(row: Pick<StagedRow, "status" | "matchPass" | "matchedTransactionId">): boolean {
  return row.status === "MATCHED" && row.matchPass === 0 && row.matchedTransactionId !== null;
}

/** Waiting to be added: unreviewed, or confirmed with no transaction behind it. */
export function isWaitingRow(row: Pick<StagedRow, "status" | "matchedTransactionId">): boolean {
  return row.status === "PARSED" || row.status === "DRAFT" || (row.status === "CONFIRMED" && row.matchedTransactionId === null);
}

export interface BatchReconciliation {
  readonly patches: readonly { rowId: string; patch: RowStatusPatch }[];
  /** The rows as they read once the patches apply. */
  readonly rows: readonly StagedRow[];
  readonly status: "COMPLETED" | "PARTIAL";
  readonly rowsImported: number;
  readonly rowsDuplicate: number;
}

/**
 * Reconciles a batch's staged rows against the live ledger (D3). Pure.
 *
 * - A row linked to a transaction that was since removed needs review again:
 *   back to `PARSED` — unless another live transaction has its fingerprint, in
 *   which case it is relinked as recognised.
 * - A waiting row (or an unlinked `MATCHED` row) whose fingerprint has a live
 *   transaction is recognised: `MATCHED`, pass 0, linked.
 * - Skipped (`REJECTED`) and draft rows are the owner's and stay as they are.
 *
 * Status: `COMPLETED` when nothing is waiting, otherwise `PARTIAL`.
 */
export function planBatchReconciliation(
  accountId: AccountId,
  rows: readonly StagedRow[],
  liveTransactionIds: ReadonlySet<string>,
  liveByFingerprint: ReadonlyMap<string, string>,
): BatchReconciliation {
  const patches: { rowId: string; patch: RowStatusPatch }[] = [];
  const after: StagedRow[] = [];
  const recognise = (row: StagedRow, transactionId: string): StagedRow => {
    const patch: RowStatusPatch = { status: "MATCHED", matchedTransactionId: transactionId, matchPass: Ordinal(0) };
    patches.push({ rowId: row.id, patch });
    return { ...row, status: "MATCHED", matchedTransactionId: transactionId, matchPass: Ordinal(0) };
  };
  for (const row of rows) {
    if (row.status === "REJECTED" || row.status === "DRAFT") {
      after.push(row);
      continue;
    }
    const livePrint = liveByFingerprint.get(stagedRowFingerprint(accountId, row)) ?? null;
    const linkedLive = row.matchedTransactionId !== null && liveTransactionIds.has(row.matchedTransactionId);
    if (row.matchedTransactionId !== null && !linkedLive) {
      if (livePrint) after.push(recognise(row, livePrint));
      else {
        const patch: RowStatusPatch = { status: "PARSED", matchedTransactionId: null, matchPass: null };
        patches.push({ rowId: row.id, patch });
        after.push({ ...row, status: "PARSED", matchedTransactionId: null, matchPass: null });
      }
      continue;
    }
    if (row.matchedTransactionId === null && livePrint && (isWaitingRow(row) || row.status === "MATCHED")) {
      after.push(recognise(row, livePrint));
      continue;
    }
    if (row.status === "MATCHED" && row.matchedTransactionId === null) {
      // Flagged at staging because the fingerprint existed; that transaction is gone.
      const patch: RowStatusPatch = { status: "PARSED", matchedTransactionId: null, matchPass: null };
      patches.push({ rowId: row.id, patch });
      after.push({ ...row, status: "PARSED", matchedTransactionId: null, matchPass: null });
      continue;
    }
    after.push(row);
  }
  return {
    patches,
    rows: after,
    status: after.some(isWaitingRow) ? "PARTIAL" : "COMPLETED",
    rowsImported: after.filter((row) => row.status === "CONFIRMED" && row.matchedTransactionId !== null).length,
    rowsDuplicate: after.filter((row) => row.status === "MATCHED").length,
  };
}

/* ═══ Reconciliation ══════════════════════════════════════════════════ */

export interface ReconciliationInput {
  /** The closing balance the statement prints, signed as the account's own balance. */
  readonly statementClosing: Money;
  /** The ledger's balance for the same account on the same date. */
  readonly ledgerClosing: Money;
  readonly asOf: CalendarDate;
  /** Rows in the statement that the matcher could not tie to a transaction. */
  readonly unmatchedStatementRows: Count;
  /** Transactions in the window that no statement row explains. */
  readonly unexplainedTransactions: Count;
}

export interface ReconciliationReport {
  readonly asOf: CalendarDate;
  readonly statementClosing: Money;
  readonly ledgerClosing: Money;
  /** `statement − ledger`: positive means the ledger is missing money coming in. */
  readonly difference: Money;
  readonly isReconciled: boolean;
  readonly findings: readonly string[];
}

/**
 * Reconciliation as a **comparison**, not a mutation.
 *
 * The obvious design — flip the matched postings to `RECONCILED` — was rejected,
 * and the reason is structural rather than aesthetic. Invariant L10 (reconciled
 * postings are immutable) is currently enforced *by the absence of any
 * posting-level write path*; adding one so the reconcile screen can stamp a
 * status would reintroduce exactly the hole L10 exists to close, in return for a
 * flag. What the user actually needs from reconciliation is the difference and its
 * explanation, and both are derivable.
 *
 * So this reports, and the user acts: a cash difference becomes an adjustment
 * transaction (see `CashInHand.reconcileTo`), a missing row becomes an import.
 */
export function reconcile(input: ReconciliationInput): ReconciliationReport {
  const difference = input.statementClosing.minus(input.ledgerClosing);
  const findings: string[] = [];

  if (!difference.isZero) {
    findings.push(
      difference.isPositive
        ? `The statement is ${difference.toString()} higher than the ledger — money came in that is not recorded.`
        : `The ledger is ${difference.negated().toString()} higher than the statement — something is recorded twice, or an outflow is missing.`,
    );
  }
  if (input.unmatchedStatementRows > 0) {
    findings.push(
      `${input.unmatchedStatementRows} statement row(s) have no transaction in the ledger.`,
    );
  }
  if (input.unexplainedTransactions > 0) {
    findings.push(
      `${input.unexplainedTransactions} recorded transaction(s) do not appear on the statement.`,
    );
  }

  return {
    asOf: input.asOf,
    statementClosing: input.statementClosing,
    ledgerClosing: input.ledgerClosing,
    difference,
    // Reconciled means the balances agree. Unmatched rows on either side with a
    // zero difference are worth showing, but they cancel out — most often a
    // transfer recorded on the far side — and calling that "not reconciled" would
    // train the user to ignore the flag.
    isReconciled: difference.isZero,
    findings,
  };
}

/* ═══ Budgets ═════════════════════════════════════════════════════════ */

/** One category's budget for one month. */
export interface BudgetEnvelope {
  readonly accountId: AccountId;
  /** `YYYY-MM`. */
  readonly month: string;
  /** What was set aside. */
  readonly budgeted: Money;
  /**
   * What was spent, **negative** — the sign convention of `30-CALCULATIONS.md` §7,
   * kept rather than flipped so the four formulas read exactly as documented.
   */
  readonly spent: Money;
  /**
   * Whether a leftover (or an overspend) rolls into next month.
   *
   * This is the flag that makes envelope budgeting expressible: with it off, an
   * overspend is absorbed by next month's income and the category starts clean;
   * with it on, the category carries its own debt, which is the whole point of
   * envelopes.
   */
  readonly carryover: boolean;
}

export interface EnvelopeState {
  readonly accountId: AccountId;
  readonly month: string;
  readonly budgeted: Money;
  readonly spent: Money;
  /** `budgeted + spent + carried-in`. Negative means overspent. */
  readonly leftover: Money;
  /** `max(0, leftover)` — invariant U02. */
  readonly leftoverPositive: Money;
  /** What came in from the previous month, after that month's carryover rule. */
  readonly carriedIn: Money;
}

export interface MonthBudget {
  readonly month: string;
  readonly envelopes: readonly EnvelopeState[];
  /** `Σ` of the previous month's non-carryover overspends, as a negative amount. */
  readonly lastMonthOverspent: Money;
  readonly totalBudgeted: Money;
  /** `available + lastMonthOverspent − totalBudgeted − buffered` (budgeted is positive). */
  readonly toBudget: Money;
  /** U01: in envelope mode, `Σ budgeted` must not exceed available funds. */
  readonly warnings: readonly string[];
}

/**
 * Actual's envelope arithmetic, month by month.
 *
 * Written as a fold over months rather than a formula per cell because every term
 * depends on the previous month: `leftover[c,m]` needs `leftover[c,m−1]`, and the
 * carryover flag decides whether a *negative* leftover propagates or is truncated
 * to zero and charged to the month instead. Recomputing a single month in
 * isolation is therefore impossible, and pretending otherwise is how a budget app
 * ends up with a total that depends on which screen you opened first.
 */
export class BudgetLedger {
  /**
   * @param months Envelopes grouped by month, in chronological order.
   */
  plan(
    months: readonly {
      month: string;
      envelopes: readonly BudgetEnvelope[];
      /** Income available to allocate this month. */
      availableFunds: Money;
      /** Held back deliberately, e.g. next month's rent. */
      buffered?: Money;
    }[],
  ): readonly MonthBudget[] {
    const previous = new Map<string, { leftover: Money; carryover: boolean }>();
    const out: MonthBudget[] = [];

    for (const month of months) {
      const envelopes: EnvelopeState[] = [];
      const currency = month.availableFunds.currency;
      let totalBudgeted = Money.zero(currency);
      let lastMonthOverspent = Money.zero(currency);

      // The previous month's overspends are charged to this month for every
      // category that does NOT carry over — including categories with no envelope
      // this month, which is why this loops over `previous` rather than over the
      // current month's envelopes.
      for (const state of previous.values()) {
        if (!state.carryover && state.leftover.isNegative) {
          lastMonthOverspent = lastMonthOverspent.plus(state.leftover);
        }
      }

      for (const envelope of month.envelopes) {
        const before = previous.get(envelope.accountId.value);
        const carriedIn = before
          ? before.carryover
            ? before.leftover
            : maxZero(before.leftover)
          : Money.zero(currency);

        const leftover = envelope.budgeted.plus(envelope.spent).plus(carriedIn);
        totalBudgeted = totalBudgeted.plus(envelope.budgeted);

        envelopes.push({
          accountId: envelope.accountId,
          month: envelope.month,
          budgeted: envelope.budgeted,
          spent: envelope.spent,
          leftover,
          leftoverPositive: maxZero(leftover),
          carriedIn,
        });
      }

      const buffered = month.buffered ?? Money.zero(currency);
      const toBudget = month.availableFunds
        .plus(lastMonthOverspent)
        // `budgeted` is stored positive here (Actual stores it negative), so the
        // allocation is subtracted: "available less allocated".
        .minus(totalBudgeted)
        .minus(buffered);

      const warnings: string[] = [];
      if (totalBudgeted.isGreaterThan(month.availableFunds)) {
        warnings.push(
          `Budgeted ${totalBudgeted.toString()} against ${month.availableFunds.toString()} available (U01).`,
        );
      }

      out.push({
        month: month.month,
        envelopes,
        lastMonthOverspent,
        totalBudgeted,
        toBudget,
        warnings,
      });

      // Carry this month's state forward, keeping categories that vanished this
      // month so an unspent overspend is not quietly forgiven.
      const next = new Map(previous);
      for (const state of envelopes) {
        const envelope = month.envelopes.find((candidate) =>
          candidate.accountId.equals(state.accountId),
        );
        next.set(state.accountId.value, {
          leftover: state.leftover,
          carryover: envelope?.carryover ?? false,
        });
      }
      previous.clear();
      for (const [key, value] of next) previous.set(key, value);
    }

    return out;
  }

  /**
   * How far through a budget one category is, for the warning bar.
   *
   * Returned in basis points rather than as a rounded percentage: `Percentage`
   * exists for this, and an integer percent would make ₹9,999 of a ₹10,000 budget
   * read as "100%" and hide the fact that it has not been breached.
   */
  static utilisationBasisPoints(spent: Money, budgeted: Money): bigint | null {
    if (budgeted.isZero) return null;
    return (spent.abs().minor * 10_000n) / budgeted.abs().minor;
  }
}

function maxZero(amount: Money): Money {
  return amount.isNegative ? Money.zero(amount.currency) : amount;
}

/* ═══ Ports ═══════════════════════════════════════════════════════════ */

/**
 * The staged-import state machine — invariant I01.
 *
 * `DRAFT → PARSED → MATCHED → CONFIRMED | REJECTED`, and **only `CONFIRMED` rows
 * may reach the ledger**. The states are worth having as data rather than as a
 * boolean because the review screen is built from them: "12 look like duplicates,
 * 3 could not be read, 198 are ready" is the screen, and it is a `GROUP BY`.
 */
export type ImportRowStatus = "DRAFT" | "PARSED" | "MATCHED" | "CONFIRMED" | "REJECTED";

export type ImportBatchStatus = "COMPLETED" | "PARTIAL" | "FAILED" | "UNDONE";

/** What a staged row holds, once parsed. Serialisable: it round-trips as JSON. */
export interface StagedRow {
  readonly id: string;
  readonly batchId: string;
  readonly rowIndex: Ordinal;
  readonly status: ImportRowStatus;
  readonly date: CalendarDate;
  readonly description: string;
  readonly reference: string | null;
  readonly amount: Money;
  readonly direction: RowDirection;
  readonly balanceAfter: Money | null;
  readonly occurrence: Ordinal;
  /** The source line, verbatim, so a re-parse never needs the original file. */
  readonly raw: string;
  /** The category the categoriser proposed, which the user may override. */
  readonly proposedAccountId: AccountId | null;
  readonly intent: MovementIntent;
  readonly because: string;
  /** Set once the matcher claims this row duplicates an existing transaction. */
  readonly matchedTransactionId: string | null;
  readonly matchPass: Ordinal | null;
  readonly rejectedReason: string | null;
  /**
   * The source's own stable id, carried onto the posted transaction's
   * `externalId` (unique among live rows). Only a mutable pull source (Wallet)
   * sets it; file imports leave it null so their behaviour is unchanged.
   */
  readonly externalId?: string | null;
}

/**
 * What the parse could prove about itself, in domain vocabulary.
 *
 * Mirrors `infra/statements.ts`'s `StatementVerdict` structurally rather than
 * importing it, for the same reason `StatementMovement` does: `tests/layout.spec.ts`
 * enforces that a use case may not know about infra, and the *shape* of a
 * reconciliation result is domain vocabulary while pdf.js is not.
 */
export type ImportTrust = "RECONCILED" | "UNVERIFIED" | "BROKEN";

export interface ImportVerdict {
  readonly trust: ImportTrust;
  /** Rows whose printed balance was testable. `0` means the file printed none. */
  readonly checked: Count;
  readonly breaks: readonly {
    readonly rowIndex: Ordinal;
    readonly expected: Money;
    readonly printed: Money;
  }[];
  /** Which source column index was read as which role. */
  readonly mapping: Readonly<Record<string, Ordinal>>;
  readonly closingBalance: Money | null;
  /**
   * Whether the bank's own printed totals agreed with the rows that were read.
   *
   * Kept beside `breaks` rather than folded into it because the two answer
   * different questions. `breaks` says the rows disagree with each other;
   * this says the rows disagree with the statement — which is the only evidence
   * that can notice a transaction nobody read at all.
   */
  readonly controls: { readonly status: "ABSENT" | "MATCHED" | "MISMATCHED"; readonly detail: string | null };
}

/**
 * Everything the import knows about how well it read the file.
 *
 * Stored so the review screen can answer "how was this read, and can I trust
 * it?" months later. Until now `problems` was computed at parse time, counted,
 * and discarded - the `problems_json` column has existed unused since the schema
 * was written, and a user whose statement lost 28 lines saw the number 28 and
 * nothing else.
 */
export interface ImportDiagnostics {
  readonly verdict: ImportVerdict;
  readonly problems: readonly {
    readonly rowIndex: Ordinal;
    readonly reason: string;
    readonly raw: string;
  }[];
  /**
   * Set only when the user imported a statement whose balance did not reconcile,
   * with the reason they gave. Kept forever: a batch that entered the ledger on a
   * human override must stay findable as one.
   */
  readonly override: { readonly reason: string; readonly at: string } | null;
  /**
   * What the statement said about itself: whose account, and which period.
   *
   * Only the last four digits of the account number are kept. The full number
   * identifies the person to anyone who reads the database, it is not needed to
   * answer the one question asked of it, and a diagnostic blob is the last place
   * it should live forever.
   *
   * The period is stored as ISO dates so a later import can be compared against
   * it — the December statement that overlapped the previous one by two days had
   * nothing to be checked against, because no batch recorded what it covered.
   */
  readonly statement: {
    readonly accountSuffix: string | null;
    readonly periodFrom: string | null;
    readonly periodTo: string | null;
  } | null;
  /**
   * Things worth saying out loud that are not, by themselves, a refusal.
   *
   * An account number that does not match, a period overlapping a batch already
   * imported, a month with no statement covering it. None of these makes the
   * arithmetic wrong, and all of them make the balance sheet wrong.
   */
  readonly warnings: readonly string[];
  /**
   * A stable name for the *shape* of the file this batch came from.
   *
   * Its only purpose is to notice change. When two batches share a fingerprint
   * and disagree about which column held the balance, the bank altered its
   * export and the user should hear about it. The stored mapping is never
   * applied to a parse - a mapping that is trusted rather than re-derived is the
   * one mechanism that could make a reading *less* suspicious than it deserves,
   * and a bank that moves a column while the file's shape holds would be
   * misparsed confidently.
   */
  readonly fingerprint: string | null;
}

export interface ImportBatchRecord {
  readonly id: string;
  readonly kind: "BANK_STATEMENT" | "TRADE_BOOK" | "HOLDINGS";
  readonly accountId: AccountId | null;
  readonly fileName: string;
  readonly fileHash: string;
  readonly rowsRead: Count;
  readonly rowsImported: Count;
  readonly rowsDuplicate: Count;
  readonly rowsFailed: Count;
  readonly status: ImportBatchStatus;
  /** `null` for trade-book and holdings imports, which have no balance to check. */
  readonly diagnostics: ImportDiagnostics | null;
}

/** A filtered, keyset-paged slice of the import history. */
export interface ImportBatchPageQuery {
  /** Case-insensitive "file name contains". */
  readonly q?: string;
  readonly status?: ImportBatchStatus;
  readonly accountId?: string;
  /** `YYYY-MM`: only batches with at least one row dated in that month. */
  readonly month?: string;
  /** Opaque cursor from a previous page's `olderCursor`. */
  readonly before?: string;
  /** Opaque cursor from a previous page's `newerCursor`. */
  readonly after?: string;
  readonly limit?: Count;
}

export interface ImportBatchPage {
  /** Newest first. */
  readonly batches: readonly ImportBatchRecord[];
  readonly olderCursor: string | null;
  readonly newerCursor: string | null;
}

/** Per-batch figures the history needs, from one aggregate over the rows. */
export interface ImportBatchStats {
  readonly batchId: string;
  /** Staged but not yet added: `PARSED`, or `CONFIRMED` with no transaction. */
  readonly remaining: Count;
  /** ISO dates of the earliest and latest row, or null for an empty batch. */
  readonly firstDate: string | null;
  readonly lastDate: string | null;
}

/**
 * One coverage cell for an account and month of a year (import-batch-reconciliation D5).
 * `rows` counts only staged rows linked to a live transaction — what is really
 * in the ledger. `staged` is rows still waiting (not added, not skipped) and
 * `skipped` rows the owner rejected; neither counts as covered.
 */
export interface ImportCoverageCell {
  readonly accountId: string;
  /** 1–12. */
  readonly month: Ordinal;
  /** Distinct live transactions backed by an uploaded statement. */
  readonly rows: Count;
  /** Distinct live transactions recorded by Wallet sync batches (may overlap `rows`). */
  readonly synced: Count;
  readonly staged: Count;
  readonly skipped: Count;
}

/** What one month square on /imports means. */
export type CoverageMonthState = "imported" | "synced" | "syncedQuiet" | "staged" | "missing";

/** The Wallet sync span of a linked account: first entry Wallet sent to the last sync. */
export interface WalletSyncSpan {
  readonly firstEntryOn: CalendarDate;
  readonly lastSyncedOn: CalendarDate;
}

/**
 * Classifies a month square (money-pages-v3-redesign §5). A statement wins; then
 * Wallet entries; then staged rows. A month with no entries inside a linked
 * account's sync span is "synced, nothing happened", not a gap: Wallet already
 * reported everything up to its last sync.
 */
export class CoverageMonthClassifier {
  classify(
    cell: Pick<ImportCoverageCell, "rows" | "synced" | "staged"> | undefined,
    year: Ordinal,
    month: Ordinal,
    span: WalletSyncSpan | null,
  ): CoverageMonthState {
    if (cell && Number(cell.rows) > 0) return "imported";
    if (cell && Number(cell.synced) > 0) return "synced";
    if (cell && Number(cell.staged) > 0) return "staged";
    if (span && this.within(year, month, span)) return "syncedQuiet";
    return "missing";
  }

  private within(year: Ordinal, month: Ordinal, span: WalletSyncSpan): boolean {
    const key = Number(year) * 12 + Number(month);
    const from = span.firstEntryOn.year * 12 + span.firstEntryOn.month;
    const to = span.lastSyncedOn.year * 12 + span.lastSyncedOn.month;
    return key >= from && key <= to;
  }
}

/**
 * Persistence for staged imports.
 *
 * `findBatchByFileHash` is invariant I02 (re-importing the same bytes is a no-op)
 * and belongs here rather than in a use case: the hash is the only thing that can
 * answer it, and asking the question anywhere else means one caller will forget.
 */
/** A change to one staged row; an omitted field keeps its stored value. */
export interface RowStatusPatch {
  status: ImportRowStatus;
  proposedAccountId?: AccountId | null;
  matchedTransactionId?: string | null;
  matchPass?: Ordinal | null;
  rejectedReason?: string | null;
}

export interface ImportRepository {
  findBatchByFileHash(userId: UserId, fileHash: string): Promise<ImportBatchRecord | null>;

  /** Writes the batch and its rows together — a half-staged import is not a state. */
  createBatch(
    userId: UserId,
    batch: ImportBatchRecord,
    rows: readonly StagedRow[],
  ): Promise<void>;

  findBatch(userId: UserId, batchId: string): Promise<ImportBatchRecord | null>;

  /** Recent batches, newest first — the import screen's history. */
  listBatches(userId: UserId, limit?: Count): Promise<readonly ImportBatchRecord[]>;

  listRows(
    userId: UserId,
    batchId: string,
    options?: { statuses?: readonly ImportRowStatus[] },
  ): Promise<readonly StagedRow[]>;

  /**
   * Rows staged but not yet in the ledger, grouped by the account they would land
   * in.
   *
   * One query rather than a batch-by-batch walk, because the screens that need it
   * are the dashboard and the account list — a per-batch loop there is a query per
   * import for the life of the account.
   *
   * The reason this exists at all: a half-posted import leaves a balance that is
   * arithmetically correct and materially wrong, and nothing said so. A statement
   * whose outflows are still in the review queue reads as a healthier account than
   * the bank thinks you have.
   */
  pendingRowCounts(
    userId: UserId,
  ): Promise<readonly { accountId: string; rows: Count; batches: Count; pending: readonly PendingImportBatch[] }[]>;

  setRowStatus(userId: UserId, rowId: string, patch: RowStatusPatch): Promise<void>;

  /**
   * Many {@link setRowStatus} patches in one database transaction (12h): either
   * all land or none do, and a 450-row statement is one commit rather than 450.
   */
  setRowStatuses(
    userId: UserId,
    patches: readonly { rowId: string; patch: RowStatusPatch }[],
  ): Promise<void>;

  /** Records the outcome counts once a batch has been posted or undone. */
  setBatchOutcome(
    userId: UserId,
    batchId: string,
    outcome: {
      status: ImportBatchStatus;
      rowsImported?: Count;
      rowsDuplicate?: Count;
      rowsFailed?: Count;
      completedAt?: Date;
    },
  ): Promise<void>;

  /**
   * Filtered history, paged by keyset on (created, id) in the database — no
   * ceiling, no in-memory filtering. Additive alongside `listBatches`.
   */
  pageBatches(userId: UserId, query: ImportBatchPageQuery): Promise<ImportBatchPage>;

  /** Remaining count and row-date range for many batches in one query. */
  batchStats(userId: UserId, batchIds: readonly string[]): Promise<readonly ImportBatchStats[]>;

  /**
   * Rows per account per month for one calendar year, from live (not undone)
   * bank-statement batches. One aggregate query; months with no rows are absent.
   */
  coverage(userId: UserId, year: Ordinal): Promise<readonly ImportCoverageCell[]>;

  /**
   * The newest open (not posted to completion, not undone, not hidden) pull
   * batch for one account whose file hash starts with `fileHashPrefix`
   * (`pull:<externalIdPrefix>:`). A re-run of the same pull source appends to it
   * instead of staging a second copy of rows it is still holding.
   */
  findOpenPullBatch(
    userId: UserId,
    accountId: AccountId,
    fileHashPrefix: string,
  ): Promise<ImportBatchRecord | null>;

  /**
   * Rows staged by one pull source for one account whose `externalId` is in
   * `externalIds`, across every live (not undone, not hidden) batch with that
   * file-hash prefix. Chunked set query: what a re-run must not stage again.
   */
  findPullRowsByExternalIds(
    userId: UserId,
    accountId: AccountId,
    fileHashPrefix: string,
    externalIds: readonly string[],
  ): Promise<readonly StagedRow[]>;

  /**
   * Live (not tombstoned) transactions by fingerprint, fingerprint → transaction
   * id. Chunked set query; what "already recorded" means before posting
   * (import-batch-reconciliation D2).
   */
  liveTransactionsByFingerprint(
    userId: UserId,
    fingerprints: readonly string[],
  ): Promise<ReadonlyMap<string, string>>;

  /** Which of these transaction ids are live. Chunked set query (D3). */
  liveTransactionIds(userId: UserId, ids: readonly string[]): Promise<ReadonlySet<string>>;

  /**
   * Other live batches with a row linked to a transaction this batch created —
   * what must reconcile after this batch is undone (D3).
   */
  batchesLinkedToBatchTransactions(userId: UserId, batchId: string): Promise<readonly string[]>;

  /**
   * Writes a reconciliation (D3) in one audited database transaction: the row
   * patches and the batch outcome. Callers only call this when something changed.
   */
  applyReconciliation(
    userId: UserId,
    batchId: string,
    patches: readonly { rowId: string; patch: RowStatusPatch }[],
    outcome: {
      status: ImportBatchStatus;
      rowsImported: Count;
      rowsDuplicate: Count;
      /** Set when the batch completes; omitted keeps the stored value. */
      completedAt?: Date;
    },
  ): Promise<void>;

  /**
   * Unposted rows (`PARSED`, `MATCHED` unlinked or `CONFIRMED` without a
   * transaction) in the user's *other* pending (`PARTIAL`) batches for one
   * account, with their batch's name and staging date — for the cross-batch
   * overlap warning (D4). One query.
   */
  unpostedRowsInOtherPendingBatches(
    userId: UserId,
    accountId: AccountId,
    excludeBatchId: string,
  ): Promise<readonly { batchId: string; fileName: string; stagedOn: string; row: StagedRow }[]>;

  /** The highest row index in a batch, or -1 when it has none. */
  maxRowIndex(userId: UserId, batchId: string): Promise<number>;

  /**
   * Appends staged rows to an existing batch, in one audited database
   * transaction: the rows, the batch counters (`rowsRead`, `rowsDuplicate`), the
   * batch back to `PARTIAL`, and any `supersede` rows (an older unposted copy of
   * an entry the source has since changed, in any of the user's batches) marked
   * `REJECTED` with `reason`.
   */
  appendRows(
    userId: UserId,
    batchId: string,
    rows: readonly StagedRow[],
    supersede?: { readonly rowIds: readonly string[]; readonly reason: string },
  ): Promise<void>;

  /** Hides an import batch and its staged rows after it has been undone. */
  softDeleteBatch(userId: UserId, batchId: string, at: Date): Promise<void>;

  /**
   * Hides every batch staged against one account, with its rows. Returns how many.
   *
   * Deleting an account and leaving its imports behind is not a tidiness problem:
   * the orphaned batches keep counting towards the review queue shown on the
   * accounts page, and their file hashes keep rejecting the same statement as an
   * already-seen duplicate — so the account cannot be rebuilt from the file it was
   * built from in the first place.
   */
  softDeleteBatchesForAccount(userId: UserId, accountId: AccountId, at: Date): Promise<Count>;
}

export interface CategoryRuleRepository {
  list(userId: UserId): Promise<readonly KeywordRule[]>;
  saveMany(userId: UserId, rules: readonly Omit<KeywordRule, "id">[]): Promise<Count>;
  /** Surfaces dead rules for cleanup, and proves which rule categorised a row. */
  bumpMatchCounts(userId: UserId, ruleIds: readonly string[]): Promise<void>;
}

/** The user's own accounts and family, for self-transfer detection. */
export interface SelfPayeeQuery {
  list(userId: UserId): Promise<readonly string[]>;
}

export interface StoredBudget {
  readonly id: string;
  readonly accountId: AccountId;
  /** `YYYY-MM`, or null for the recurring default. */
  readonly month: string | null;
  readonly limit: Money;
  readonly warnAtPercent: Percentage;
  readonly carryover: boolean;
}

export interface BudgetRepository {
  /**
   * Every budget row that could apply to these months: the month-specific rows
   * and the recurring defaults, in one round trip. Resolution — a specific month
   * overriding its default — is {@link resolveBudgets}, which is policy and does
   * not belong in SQL.
   */
  listFor(userId: UserId, months: readonly string[]): Promise<readonly StoredBudget[]>;

  upsert(userId: UserId, budget: Omit<StoredBudget, "id">): Promise<string>;

  remove(userId: UserId, budgetId: string, at: Date): Promise<void>;
}

/**
 * Which budget applies to a category in a month: the month's own row if there is
 * one, otherwise the recurring default.
 *
 * Kept out of the repository deliberately. "A specific month overrides the
 * default" is a rule someone will want to see and change, and expressed as a
 * `COALESCE` in a query it would be invisible — and duplicated in the second
 * query that needed it.
 */
export function resolveBudgets(
  budgets: readonly StoredBudget[],
  month: string,
): readonly StoredBudget[] {
  const specific = new Map<string, StoredBudget>();
  const recurring = new Map<string, StoredBudget>();
  for (const budget of budgets) {
    if (budget.month === month) specific.set(budget.accountId.value, budget);
    else if (budget.month === null) recurring.set(budget.accountId.value, budget);
  }
  const out = [...specific.values()];
  for (const [accountId, budget] of recurring) {
    if (!specific.has(accountId)) out.push({ ...budget, month });
  }
  return out.sort((a, b) => (a.accountId.value < b.accountId.value ? -1 : 1));
}

/* ═══ Coverage gap ════════════════════════════════════════════════════ */

/**
 * A period the ledger does not cover, measured in rupees.
 *
 * The balance on an account whose statements start mid-life is **wrong, and
 * knowably wrong by an exact amount**. A statement declares the balance it
 * inherits; if the ledger disagrees on that date, every figure after it is off
 * by the difference — not approximately, exactly.
 *
 * This is the five-figure version of a warning that already exists as a sentence
 * at import time (`StageStatementImport.openingBalanceWarning`). A sentence
 * shown once during an import does not help someone reading the account three
 * months later, and a UI cannot lay out a sentence: it needs the numbers apart
 * so it can right-align them, mark the difference as the actionable one, and
 * state the arithmetic rather than assert a conclusion.
 *
 * **Nothing here manufactures a balance.** An opening-balance posting would make
 * the account add up and make the ledger a work of fiction. The owner's standing
 * choice is to be told, and this is the telling.
 */
export interface CoverageGap {
  /**
   * The last date the ledger has coverage for, or `null` when the account has no
   * postings at all before the statement — a genuinely new account rather than a
   * gap, which the UI words differently.
   */
  readonly coveredTo: CalendarDate | null;
  /** The first date the later statement covers. */
  readonly resumesOn: CalendarDate;
  /** What the ledger holds on the day before `resumesOn`. */
  readonly ledgerBalance: Money;
  /** What the statement says it inherited on that day. */
  readonly impliedOpening: Money;
  /**
   * `impliedOpening − ledgerBalance`. Signed, and the sign is information: a
   * positive difference means the ledger is **short** by that much, a negative
   * one means it is over, which happens when the missing period was net
   * spending. Both are reported; neither is shown as an absolute value.
   */
  readonly difference: Money;
}

/**
 * The gap between what a statement inherited and what the ledger holds.
 *
 * `null` when they agree, which is the ordinary case and must stay silent — a
 * notice that appears when nothing is wrong is a notice nobody reads.
 *
 * Pure, and takes `ledgerBalance` rather than a repository, so the rule is
 * testable without a database (`RULES.md` §8.10). The caller supplies the
 * balance because only the caller knows which user's ledger to ask.
 */
export function coverageGap(input: {
  readonly coveredTo: CalendarDate | null;
  readonly resumesOn: CalendarDate;
  readonly ledgerBalance: Money;
  readonly impliedOpening: Money;
}): CoverageGap | null {
  if (input.impliedOpening.equals(input.ledgerBalance)) return null;
  return {
    coveredTo: input.coveredTo,
    resumesOn: input.resumesOn,
    ledgerBalance: input.ledgerBalance,
    impliedOpening: input.impliedOpening,
    difference: input.impliedOpening.minus(input.ledgerBalance),
  };
}

/**
 * The opening balance a statement's first row implies it inherited.
 *
 * Read backwards off the first row that carries a running balance: a credit of
 * `a` landing on a balance of `b` means the day opened at `b − a`. `null` when
 * no row carries a balance, which is the honest answer for a statement format
 * that does not print one — not zero, which would claim an empty account.
 */
export function impliedOpeningBalance(
  rows: readonly { readonly direction: "DEBIT" | "CREDIT"; readonly amount: Money; readonly balanceAfter: Money | null }[],
): Money | null {
  const first = rows.find((row) => row.balanceAfter !== null);
  if (!first?.balanceAfter) return null;
  return first.direction === "CREDIT"
    ? first.balanceAfter.minus(first.amount)
    : first.balanceAfter.plus(first.amount);
}

/** Where an import batch came from. */
export type ImportBatchSource = "WALLET" | "FILE";

/**
 * Tells a Wallet-sync batch from an uploaded file. No column records the source:
 * a Wallet pull is the only writer of a `pull:`-prefixed file hash.
 */
export class ImportBatchSourceClassifier {
  private static readonly WALLET_PREFIX = "pull:";

  source(fileHash: string): ImportBatchSource {
    return fileHash.startsWith(ImportBatchSourceClassifier.WALLET_PREFIX) ? "WALLET" : "FILE";
  }
}

/** One batch that still has staged rows nobody posted. */
export interface PendingImportBatch {
  readonly batchId: string;
  readonly source: ImportBatchSource;
  readonly rows: number;
}
