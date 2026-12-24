/**
 * "Where did my earnings go" — the principal-flow identity
 * (`_architecture/requirements/earnings-money-flow.md`, D-MF1..D-MF6).
 *
 * A read-only composition of the money journal and the ledger, allowed by the
 * owner's exception D-MF2. It never feeds net worth, ratings, standing or
 * projections, and `tests/money-journal-isolation.spec.ts` proves nothing there
 * imports it.
 *
 *   Received in-hand (+ net borrowing)
 *     = Σ groups (saved, invested, assets, spends, insurance/loans/tax)
 *     + residual ("Untracked (inferred)"; negative = "Unexplained surplus", never clamped)
 *
 * Principal only (D-MF1): interest, dividends, realised gains, revaluations and
 * corporate actions are on neither side. The ledger carries holdings at cost (a
 * SELL credits the holding with its cost basis and books the gain to income), so
 * principal = the asset postings left once income-type transactions are dropped
 * and the realised-gain leg is taken back out of the cash it landed in.
 *
 * Plain inputs, bigint minor units, INR only. No imports from the journal infra
 * or any worth / scoring code.
 */
import { Currency, Money } from "@/core/money";
import { CalendarDate, FinancialYear } from "@/core/time";
import type { UserId } from "@/core/kernel";

export const FLOW_CURRENCY = Currency.INR;

/* ─── Inputs ─────────────────────────────────────────────────────── */

/** One journal entry, already reduced to what the flow needs. `amount` is the effective net (in-hand). */
export interface FlowJournalEntry {
  readonly id: string;
  readonly occurredOn: CalendarDate;
  readonly direction: "IN" | "OUT";
  readonly category: string;
  readonly title: string;
  readonly amount: Money;
  readonly physicalAssetId: string | null;
}

/**
 * Ledger postings aggregated by (month, transaction type, account, instrument kind,
 * funding flags). `signedMinor` is debit-positive. Reversed transactions and the
 * reversals themselves are left out by the reader, so they cannot be mis-bucketed.
 */
export interface FlowLedgerRow {
  /** `YYYY-MM`. */
  readonly month: string;
  readonly txnType: string;
  readonly accountId: string;
  readonly accountType: "ASSET" | "LIABILITY" | "EQUITY" | "INCOME" | "EXPENSE";
  readonly accountSubtype: string | null;
  /** From the account's deposit terms (FD/RD/PPF/EPF/NPS), when it has them. */
  readonly depositKind: string | null;
  readonly instrumentKind: string | null;
  /** The transaction also has a leg on an equity account (opening balance, unfunded payroll contribution). */
  readonly equityFunded: boolean;
  /** The transaction also touches a loan or mortgage liability (an EMI). */
  readonly loanTxn: boolean;
  readonly signedMinor: bigint;
}

/** Port: the owner-scoped ledger aggregate (adapter: `src/infra/money-flow-store.ts`). */
export interface MoneyFlowLedgerReader {
  flowRows(userId: UserId, asOf: CalendarDate): Promise<{ rows: readonly FlowLedgerRow[]; skippedOtherCurrency: number; hasLoans: boolean }>;
}

export interface FlowPremium {
  readonly on: CalendarDate;
  readonly amount: Money;
}

export interface MoneyFlowInput {
  readonly journal: readonly FlowJournalEntry[];
  readonly ledger: readonly FlowLedgerRow[];
  readonly premiums: readonly FlowPremium[];
  /** The owner has at least one loan or mortgage account in the ledger. */
  readonly hasLedgerLoans: boolean;
  /** Ledger legs in a currency other than INR, left out. */
  readonly skippedOtherCurrency: number;
}

/* ─── Groups (D-MF5) ─────────────────────────────────────────────── */

export const FLOW_GROUPS = [
  { key: "SAVED", label: "Saved" },
  { key: "INVESTED", label: "Invested" },
  { key: "ASSETS", label: "Assets purchased" },
  { key: "GADGETS", label: "Gadgets & electronics" },
  { key: "EDUCATION", label: "Education & learning" },
  { key: "HEALTH", label: "Health & fitness" },
  { key: "PERSONAL", label: "Personal & lifestyle" },
  { key: "FAMILY", label: "Family support" },
  { key: "OBLIGATIONS", label: "Insurance, loans & tax" },
] as const;
export type FlowGroupKey = (typeof FLOW_GROUPS)[number]["key"];

/** Journal OUT category → group and child label. */
const SPEND_MAP: Readonly<Record<string, { group: FlowGroupKey; child: string; label: string }>> = {
  GADGET_ELECTRONICS: { group: "GADGETS", child: "GADGET_ELECTRONICS", label: "Gadgets & electronics" },
  EDUCATION: { group: "EDUCATION", child: "EDUCATION", label: "Education" },
  HEALTH_FITNESS: { group: "HEALTH", child: "HEALTH_FITNESS", label: "Gym & fitness" },
  MEDICAL: { group: "HEALTH", child: "MEDICAL", label: "Medical" },
  TRAVEL: { group: "PERSONAL", child: "TRAVEL", label: "Travel" },
  FURNITURE_APPLIANCE: { group: "PERSONAL", child: "FURNITURE_APPLIANCE", label: "Furniture & appliances" },
  WEDDING_EVENT: { group: "PERSONAL", child: "WEDDING_EVENT", label: "Wedding & events" },
  GIFT_GIVEN: { group: "PERSONAL", child: "GIFT_GIVEN", label: "Gifts given" },
  OTHER_OUT: { group: "PERSONAL", child: "OTHER_OUT", label: "Other major spend" },
  FAMILY_SUPPORT: { group: "FAMILY", child: "FAMILY_SUPPORT", label: "Family support" },
  PROPERTY_HOME: { group: "ASSETS", child: "PROPERTY", label: "Property & land" },
  JEWELLERY_GOLD: { group: "ASSETS", child: "GOLD_JEWELLERY", label: "Gold & jewellery" },
  VEHICLE: { group: "ASSETS", child: "VEHICLE", label: "Vehicle" },
  TAX_PAID: { group: "OBLIGATIONS", child: "TAX", label: "Tax paid" },
  LOAN_REPAYMENT_LUMP: { group: "OBLIGATIONS", child: "LOAN_LUMP", label: "Lump-sum loan repayment" },
};

/** Journal IN categories that are never "received" here, with the reason shown on screen. */
const IN_EXCLUDED: Readonly<Record<string, string>> = {
  INTEREST_DIVIDEND: "Investment income — principal only, so interest and dividends are never counted.",
  REFUND_REIMBURSEMENT: "Not earned — it returns money already spent.",
  ASSET_SALE: "Not earned — the sale converts an asset you already held; the ledger carries its cost back.",
  PF_WITHDRAWAL: "Not earned — it withdraws principal already counted as kept.",
};
const IN_CHILD: Readonly<Record<string, { child: string; label: string }>> = {
  SALARY: { child: "PAY", label: "Salary & pay" }, BONUS: { child: "PAY", label: "Salary & pay" },
  VARIABLE_PAY: { child: "PAY", label: "Salary & pay" }, ARREARS: { child: "PAY", label: "Salary & pay" },
  LEAVE_ENCASHMENT: { child: "PAY", label: "Salary & pay" }, JOINING_RETENTION_BONUS: { child: "PAY", label: "Salary & pay" },
  GRATUITY: { child: "PAY", label: "Salary & pay" }, ESOP_RSU_SALE: { child: "ESOP", label: "ESOP / RSU sale" },
  FREELANCE: { child: "FREELANCE", label: "Freelance" }, GIFT: { child: "GIFT", label: "Gifts received" },
  OTHER_IN: { child: "OTHER", label: "Other money in" },
};
const FIRST_EARNED = new Set(Object.keys(IN_CHILD).filter((c) => c !== "GIFT" && c !== "OTHER_IN"));

/** Transaction types whose asset legs are income or revaluation, never principal. */
const NOT_PRINCIPAL_TXN = new Set(["INTEREST", "DIVIDEND", "VALUATION_ADJUSTMENT", "CORPORATE_ACTION", "REVERSAL"]);
const CASH_SUBTYPES = new Set(["BANK", "SAVINGS", "CASH", "WALLET"]);
const RETIREMENT_KINDS = new Set(["EPF", "PPF", "NPS"]);

interface ChildRef { group: FlowGroupKey; child: string; label: string }

const INSTRUMENT_CHILD: Readonly<Record<string, { child: string; label: string }>> = {
  EQUITY: { child: "STOCKS", label: "Stocks" }, ETF: { child: "ETF", label: "ETFs" }, MUTUAL_FUND: { child: "MUTUAL_FUNDS", label: "Mutual funds" },
  BOND: { child: "BONDS", label: "Bonds & G-secs" }, GOVT_SECURITY: { child: "BONDS", label: "Bonds & G-secs" },
  DIGITAL_GOLD: { child: "DIGITAL_GOLD", label: "Gold & metals (financial)" }, DIGITAL_SILVER: { child: "DIGITAL_GOLD", label: "Gold & metals (financial)" },
  DIGITAL_METAL: { child: "DIGITAL_GOLD", label: "Gold & metals (financial)" }, REIT: { child: "REIT", label: "REITs" },
  CRYPTO: { child: "CRYPTO", label: "Crypto" }, DERIVATIVE: { child: "DERIVATIVES", label: "Derivatives" },
};
const DEPOSIT_CHILD: Readonly<Record<string, { child: string; label: string }>> = {
  FIXED_DEPOSIT: { child: "FD", label: "Fixed deposits" }, RECURRING_DEPOSIT: { child: "RD", label: "Recurring deposits" },
  EPF: { child: "EPF", label: "EPF / VPF" }, PPF: { child: "PPF", label: "PPF" }, NPS: { child: "NPS", label: "NPS" },
};

/** Where an asset or liability posting's principal belongs. Exported for tests. */
export function classifyAccount(row: Pick<FlowLedgerRow, "accountType" | "accountSubtype" | "depositKind" | "instrumentKind">): ChildRef | null {
  if (row.accountType === "LIABILITY") return { group: "OBLIGATIONS", child: "DEBT", label: "Debt repaid (net principal)" };
  if (row.accountType !== "ASSET") return null;
  const subtype = row.accountSubtype ?? "OTHER";
  if (row.depositKind && DEPOSIT_CHILD[row.depositKind]) return { group: "INVESTED", ...DEPOSIT_CHILD[row.depositKind] };
  if (row.instrumentKind) return { group: "INVESTED", ...(INSTRUMENT_CHILD[row.instrumentKind] ?? { child: "OTHER_INSTRUMENTS", label: "Other investments" }) };
  if (CASH_SUBTYPES.has(subtype)) return { group: "SAVED", child: subtype === "CASH" || subtype === "WALLET" ? "CASH" : "BANK", label: subtype === "CASH" || subtype === "WALLET" ? "Cash & wallets" : "Bank & savings" };
  switch (subtype) {
    case "BROKERAGE": return { group: "SAVED", child: "BROKER_CASH", label: "Broker cash" };
    case "RECEIVABLE": return { group: "SAVED", child: "RECEIVABLE", label: "Money lent / receivable" };
    case "DEPOSIT": return { group: "INVESTED", child: "DEPOSITS", label: "Deposits" };
    case "RETIREMENT": return { group: "INVESTED", child: "RETIREMENT", label: "Retirement accounts" };
    case "REAL_ESTATE": return { group: "ASSETS", child: "PROPERTY", label: "Property & land" };
    case "PRECIOUS_METAL": return { group: "ASSETS", child: "GOLD_JEWELLERY", label: "Gold & jewellery" };
    case "VEHICLE": return { group: "ASSETS", child: "VEHICLE", label: "Vehicle" };
    default: return { group: "ASSETS", child: "OTHER_ASSETS", label: "Other assets" };
  }
}

const isRetirement = (row: FlowLedgerRow) => row.accountType === "ASSET" && (row.accountSubtype === "RETIREMENT" || RETIREMENT_KINDS.has(row.depositKind ?? ""));

/* ─── Output ─────────────────────────────────────────────────────── */

export interface FlowEntryRef { readonly id: string; readonly title: string; readonly on: CalendarDate; readonly amount: Money }
export interface FlowChild { readonly key: string; readonly label: string; readonly amount: Money; readonly topEntries: readonly FlowEntryRef[] }
export interface FlowGroup { readonly key: FlowGroupKey; readonly label: string; readonly amount: Money; readonly children: readonly FlowChild[] }
export interface FlowExcluded { readonly label: string; readonly amount: Money; readonly reason: string }
export type ResidualKind = "UNTRACKED" | "SURPLUS" | "BALANCED";

export interface FlowPeriod {
  readonly received: Money;
  readonly borrowed: Money;
  readonly groups: readonly FlowGroup[];
  readonly residual: Money;
  readonly residualKind: ResidualKind;
}
export interface FlowYear extends FlowPeriod { readonly label: string; readonly partial: boolean }

export interface MoneyFlow extends FlowPeriod {
  readonly status: "OK" | "NO_INCOME";
  readonly from: CalendarDate | null;
  readonly to: CalendarDate;
  readonly inflows: readonly FlowChild[];
  readonly years: readonly FlowYear[];
  /** Employer and payroll-deducted retirement money: never in in-hand, so neither side (D-MF6). */
  readonly payrollFunded: Money;
  readonly excluded: readonly FlowExcluded[];
}

export const FLOW_FORMULA = "Received in-hand + net borrowing = saved + invested + assets + major spends + insurance, loans & tax + untracked (inferred)";

/* ─── Computation ────────────────────────────────────────────────── */

class Bucket {
  readonly sums = new Map<string, { group: FlowGroupKey; label: string; minor: bigint; entries: FlowEntryRef[] }>();
  received = 0n;
  inflows = new Map<string, { label: string; minor: bigint; entries: FlowEntryRef[] }>();
  add(ref: ChildRef, minor: bigint, entry?: FlowEntryRef) {
    const k = `${ref.group}:${ref.child}`;
    const cur = this.sums.get(k) ?? { group: ref.group, label: ref.label, minor: 0n, entries: [] };
    cur.minor += minor;
    if (entry) cur.entries.push(entry);
    this.sums.set(k, cur);
  }
  addIn(child: string, label: string, entry: FlowEntryRef) {
    const cur = this.inflows.get(child) ?? { label, minor: 0n, entries: [] };
    cur.minor += entry.amount.minor;
    cur.entries.push(entry);
    this.inflows.set(child, cur);
    this.received += entry.amount.minor;
  }
}

const money = (minor: bigint) => Money.fromMinor(minor, FLOW_CURRENCY);
const TOP = 5;
const top = (entries: FlowEntryRef[]) => [...entries].sort((a, b) => (b.amount.minor > a.amount.minor ? 1 : b.amount.minor < a.amount.minor ? -1 : b.on.compareTo(a.on))).slice(0, TOP);

function period(bucket: Bucket): FlowPeriod {
  const debt = [...bucket.sums.entries()].find(([k]) => k === "OBLIGATIONS:DEBT")?.[1].minor ?? 0n;
  // Net new borrowing is an inflow; net repayment stays an outflow inside its group.
  const borrowed = debt < 0n ? -debt : 0n;
  const groups: FlowGroup[] = [];
  let outflow = 0n;
  for (const g of FLOW_GROUPS) {
    const children: FlowChild[] = [];
    let total = 0n;
    for (const [key, v] of bucket.sums) {
      if (v.group !== g.key) continue;
      if (key === "OBLIGATIONS:DEBT" && v.minor < 0n) continue;
      if (v.minor === 0n && v.entries.length === 0) continue;
      total += v.minor;
      children.push({ key: key.split(":")[1], label: v.label, amount: money(v.minor), topEntries: top(v.entries) });
    }
    if (children.length === 0) continue;
    children.sort((a, b) => (b.amount.minor > a.amount.minor ? 1 : b.amount.minor < a.amount.minor ? -1 : a.label.localeCompare(b.label)));
    outflow += total;
    groups.push({ key: g.key, label: g.label, amount: money(total), children });
  }
  const residual = bucket.received + borrowed - outflow;
  return { received: money(bucket.received), borrowed: money(borrowed), groups, residual: money(residual), residualKind: residual > 0n ? "UNTRACKED" : residual < 0n ? "SURPLUS" : "BALANCED" };
}

/**
 * The flow over [first earned-IN, asOf], and per financial year. Opening = ₹0 at
 * the first salary (D-MF3): ledger rows dated earlier fold into the first year,
 * so anything already held then surfaces as an unexplained surplus, honestly.
 */
export function moneyFlow(input: MoneyFlowInput, asOf: CalendarDate): MoneyFlow {
  const excludedMap = new Map<string, { label: string; minor: bigint; reason: string }>();
  const exclude = (label: string, minor: bigint, reason: string) => {
    const cur = excludedMap.get(label) ?? { label, minor: 0n, reason };
    cur.minor += minor;
    excludedMap.set(label, cur);
  };
  const journal = input.journal.filter((e) => !e.occurredOn.isAfter(asOf) && e.amount.currency.equals(FLOW_CURRENCY));
  const firstSalary = journal
    .filter((e) => e.direction === "IN" && FIRST_EARNED.has(e.category))
    .map((e) => e.occurredOn)
    .sort((a, b) => a.compareTo(b))[0] ?? null;

  const total = new Bucket();
  const years = new Map<number, Bucket>();
  const firstFy = firstSalary ? FinancialYear.containing(firstSalary).startYear : null;
  const yearOf = (date: CalendarDate) => Math.max(FinancialYear.containing(date).startYear, firstFy ?? 0);
  const both = (date: CalendarDate, fn: (b: Bucket) => void) => {
    fn(total);
    const y = yearOf(date);
    if (!years.has(y)) years.set(y, new Bucket());
    fn(years.get(y)!);
  };

  // Linked physical assets of journal spends are spend, not principal (D-MF open default).
  const linkedAssets = new Set(journal.filter((e) => e.direction === "OUT" && e.physicalAssetId).map((e) => e.physicalAssetId!));

  for (const e of journal) {
    if (firstSalary && e.occurredOn.isBefore(firstSalary)) { exclude("Before your first salary", e.amount.minor * (e.direction === "IN" ? 1n : -1n), "Opening is ₹0 at your first salary; earlier journal entries are outside the window."); continue; }
    const ref: FlowEntryRef = { id: e.id, title: e.title, on: e.occurredOn, amount: e.amount };
    if (e.direction === "IN") {
      const why = IN_EXCLUDED[e.category];
      if (why) { exclude(e.category === "INTEREST_DIVIDEND" ? "Interest & dividends (journal)" : "Not-earned money in (journal)", e.amount.minor, why); continue; }
      const child = IN_CHILD[e.category] ?? { child: "OTHER", label: "Other money in" };
      both(e.occurredOn, (b) => b.addIn(child.child, child.label, ref));
      continue;
    }
    const map = SPEND_MAP[e.category] ?? { group: "PERSONAL" as const, child: "OTHER_OUT", label: "Other major spend" };
    if (e.category === "LOAN_REPAYMENT_LUMP" && input.hasLedgerLoans) {
      exclude("Lump-sum loan repayments (journal)", e.amount.minor, "Already counted once as debt repaid from your ledger loan accounts.");
      continue;
    }
    both(e.occurredOn, (b) => b.add(map, e.amount.minor, ref));
  }

  if (!firstSalary) {
    return { status: "NO_INCOME", from: null, to: asOf, received: money(0n), borrowed: money(0n), groups: [], residual: money(0n), residualKind: "BALANCED", inflows: [], years: [], payrollFunded: money(0n), excluded: [] };
  }

  let payroll = 0n;
  let linkedMinor = 0n;
  let incomeTxnMinor = 0n;
  const OBL_INSURANCE: ChildRef = { group: "OBLIGATIONS", child: "INSURANCE", label: "Insurance premiums" };
  const OBL_INTEREST: ChildRef = { group: "OBLIGATIONS", child: "LOAN_INTEREST", label: "Loan interest & charges" };
  const SAVED_BANK: ChildRef = { group: "SAVED", child: "BANK", label: "Bank & savings" };
  for (const row of input.ledger) {
    const on = monthEnd(row.month, asOf);
    if (row.accountType === "INCOME") {
      // The realised gain of a sale landed in cash; take it back out (D-MF1).
      if (row.txnType === "SELL") both(on, (b) => b.add(SAVED_BANK, row.signedMinor));
      continue;
    }
    if (row.accountType === "EXPENSE") {
      if (row.loanTxn) both(on, (b) => b.add(OBL_INTEREST, row.signedMinor));
      continue;
    }
    if (row.accountType === "EQUITY") continue;
    if (NOT_PRINCIPAL_TXN.has(row.txnType)) { if (row.accountType === "ASSET") incomeTxnMinor += row.signedMinor; continue; }
    if (row.equityFunded && isRetirement(row)) { payroll += row.signedMinor; continue; }
    if (linkedAssets.has(row.accountId)) { linkedMinor += row.signedMinor; continue; }
    const ref = classifyAccount(row);
    if (ref) both(on, (b) => b.add(ref, row.signedMinor));
  }
  for (const p of input.premiums) {
    if (p.on.isAfter(asOf) || !p.amount.currency.equals(FLOW_CURRENCY)) continue;
    both(p.on, (b) => b.add(OBL_INSURANCE, p.amount.minor));
  }

  if (incomeTxnMinor !== 0n) exclude("Interest, dividends & revaluations (ledger)", incomeTxnMinor, "Principal only: investment income and price moves are on neither side.");
  if (linkedMinor !== 0n) exclude("Assets linked to a journal spend", linkedMinor, "Counted once, as the journal spend.");
  if (input.skippedOtherCurrency > 0) exclude(`${input.skippedOtherCurrency} ledger legs in another currency`, 0n, "Not converted; INR only.");

  const summary = period(total);
  const asOfFy = FinancialYear.containing(asOf).startYear;
  const flowYears: FlowYear[] = [...years.entries()].sort(([a], [b]) => a - b).map(([y, b]) => ({
    label: FinancialYear.startingIn(y).label, partial: y === asOfFy || y === firstFy, ...period(b),
  }));
  return {
    status: "OK", from: firstSalary, to: asOf, ...summary,
    inflows: [...total.inflows.entries()].map(([key, v]) => ({ key, label: v.label, amount: money(v.minor), topEntries: top(v.entries) }))
      .sort((a, b) => (b.amount.minor > a.amount.minor ? 1 : -1)),
    years: flowYears,
    payrollFunded: money(payroll),
    excluded: [...excludedMap.values()].map((x) => ({ label: x.label, amount: money(x.minor), reason: x.reason })),
  };
}

/** A ledger month's representative date: its last day, capped at asOf. */
function monthEnd(month: string, asOf: CalendarDate): CalendarDate {
  const [y, m] = month.split("-").map(Number);
  const iso = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return iso > asOf.toISO() ? asOf : CalendarDate.parse(iso);
}

/** Share of a part in a whole, as a 0–100 number for bars; 0 when the whole is not positive. */
export function shareOf(part: Money, whole: Money): number {
  if (whole.minor <= 0n || part.minor <= 0n) return 0;
  return Number((part.minor * 10000n) / whole.minor) / 100;
}
