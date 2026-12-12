/**
 * Mismatch resolution (statement-import-enterprise.md, amendment 2026-12-12e):
 * explanations, the reserved adjustment fingerprint, and the self-healing
 * balance adjustment — it shrinks and disappears when the real rows arrive, is
 * never doubled, and an undo restores it exactly. Also: an adjustment touches
 * no income or expense account.
 */
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { Ordinal } from "@/core/units";
import { UserId } from "@/core/kernel";
import { Account, AccountCode, AccountType } from "@/domain/accounts";
import { BalanceAdjustment, accountRef } from "@/domain/transactions";
import {
  adjustmentFor,
  adjustmentsOf,
  balanceAdjustmentFingerprint,
  checkAccountHealth,
  explainMismatch,
  lastDayOfMonth,
  planAdjustments,
  readBalanceAdjustmentFingerprint,
  withoutAdjustments,
  type AdjustmentChange,
  type LedgerMovement,
  type PrintedRow,
} from "@/domain/balance-health";
import { check, checkTrue, done, section, throws } from "./harness";

const inr = (v: string) => Money.fromRupees(v);
const d = (iso: string) => CalendarDate.parse(iso);
const INR = Currency.of("INR");

let seq = 0;
const bank = (batchId: string, on: string, signed: string, after: string, withRowId = true): PrintedRow => {
  const amount = inr(signed);
  const index = seq++;
  return {
    batchId,
    rowIndex: Ordinal(index),
    date: d(on),
    amount: amount.abs(),
    direction: amount.minor < 0n ? "DEBIT" : "CREDIT",
    balanceAfter: inr(after),
    description: `row ${on} ${signed}`,
    rowId: withRowId ? `row-${index}` : undefined,
  };
};
const mirror = (rows: PrintedRow[], prefix = "t"): LedgerMovement[] =>
  rows.map((row, i) => ({
    transactionId: `${prefix}-${row.batchId}-${i}`,
    date: row.date,
    signedAmount: row.direction === "DEBIT" ? row.amount.negated() : row.amount,
    importBatchId: row.batchId,
    description: row.description,
  }));

let adjSeq = 0;
const adjustment = (batchId: string, month: string, signed: string): LedgerMovement => ({
  transactionId: `adj-${adjSeq++}`,
  date: lastDayOfMonth(month),
  signedAmount: inr(signed),
  importBatchId: batchId,
  description: "Balance adjustment",
  fingerprint: balanceAdjustmentFingerprint(batchId, month),
});

/** What the use case does with a plan: tombstone each, re-post the non-zero ones. */
const apply = (ledger: LedgerMovement[], changes: AdjustmentChange[]): LedgerMovement[] => {
  const gone = new Set(changes.map((c) => c.transactionId));
  return [
    ...ledger.filter((m) => !gone.has(m.transactionId)),
    ...changes.filter((c) => !c.to.isZero).map((c) => adjustment(c.batchId, c.month, c.to.toDecimalString())),
  ];
};
const heal = (printed: PrintedRow[], ledger: LedgerMovement[]) => {
  const raw = checkAccountHealth({ currency: INR, printed, ledger: withoutAdjustments(ledger) });
  return planAdjustments(raw, adjustmentsOf(ledger), INR);
};
const totalOf = (ledger: LedgerMovement[]) => Money.total(ledger.map((m) => m.signedAmount), INR);

section("reserved fingerprint");
{
  const fp = balanceAdjustmentFingerprint("b-1", "2025-03");
  check("format", fp, "balance-adjustment:b-1:2025-03");
  check("reads batch", readBalanceAdjustmentFingerprint(fp)?.batchId, "b-1");
  check("reads month", readBalanceAdjustmentFingerprint(fp)?.month, "2025-03");
  check("other fingerprints are not adjustments", readBalanceAdjustmentFingerprint("import-opening:b-1"), null);
  check("null is not", readBalanceAdjustmentFingerprint(null), null);
  check("last day of Feb 2024", lastDayOfMonth("2024-02").toISO(), "2024-02-29");
  check("last day of Dec", lastDayOfMonth("2025-12").toISO(), "2025-12-31");
}

const jan = () => [
  bank("A", "2025-01-01", "1000", "1000"),
  bank("A", "2025-01-10", "-200", "800"),
  bank("A", "2025-01-20", "-50", "750"),
];
const feb = () => [bank("B", "2025-02-05", "100", "850"), bank("B", "2025-02-15", "-30", "820")];

section("explain: a doubled row is removable and explains everything");
{
  const printed = [...jan(), ...feb()];
  const ledger = [...mirror(printed), { ...mirror(printed)[1], transactionId: "dup" }];
  const health = checkAccountHealth({ currency: INR, printed, ledger });
  const why = explainMismatch(health.firstOffMonth!, health.suspects);
  check("Jan is off", health.firstOffMonth?.month, "2025-01");
  check("one removable", why?.removable.length, 1);
  check("difference -200", why?.difference.toDecimalString(), "-200.00");
  check("residual 0", why?.residual.toDecimalString(), "0.00");
}

section("explain: a missing bank row is addable from the stored statement row");
{
  const printed = [...jan(), ...feb()];
  const ledger = mirror(printed).filter((m) => m.signedAmount.compareTo(inr("-50")) !== 0);
  const health = checkAccountHealth({ currency: INR, printed, ledger });
  const why = explainMismatch(health.firstOffMonth!, health.suspects);
  check("one addable", why?.addable.length, 1);
  check("points at the stored row", why?.addable[0]?.statementRowIds.length, 1);
  check("residual 0", why?.residual.toDecimalString(), "0.00");
}

section("explain: an unexplained gap is left as the residual");
{
  const printed = [...jan(), ...feb()].map((row) => ({ ...row, rowId: undefined }));
  const ledger = mirror(printed).filter((m) => m.signedAmount.compareTo(inr("-50")) !== 0);
  const health = checkAccountHealth({ currency: INR, printed, ledger });
  const why = explainMismatch(health.firstOffMonth!, health.suspects);
  check("nothing addable without a stored row", why?.addable.length, 0);
  check("residual is the whole +50", why?.residual.toDecimalString(), "50.00");
  check("adjustment needed is -50", adjustmentFor(health.firstOffMonth!, INR).toDecimalString(), "-50.00");
  check("matching month needs none", adjustmentFor(health.months[1], INR).toDecimalString(), "0.00");
}

section("self-healing: adjust, then the missing rows arrive, adjustment disappears");
{
  const printed = [...jan(), ...feb()];
  const complete = mirror(printed);
  let ledger = complete.filter((m) => m.signedAmount.compareTo(inr("-50")) !== 0);

  // The user chooses "Add balance adjustment" for Jan.
  ledger = [...ledger, adjustment("A", "2025-01", "-50")];
  const shown = checkAccountHealth({ currency: INR, printed, ledger });
  check("adjusted Jan now matches", shown.months[0]?.status, "MATCHES");
  check("verified through Feb", shown.matchesThrough, "2025-02");
  check("adjustment is listed", shown.adjustments.length, 1);
  check("an adjustment is never a suspect", shown.suspects.length, 0);
  check("recompute is idempotent while nothing changed", heal(printed, ledger).length, 0);

  // The missing row is imported later.
  ledger = [...ledger, complete.find((m) => m.signedAmount.compareTo(inr("-50")) === 0)!];
  const plan = heal(printed, ledger);
  check("one change", plan.length, 1);
  check("it goes to zero", plan[0]?.to.toDecimalString(), "0.00");
  ledger = apply(ledger, plan);
  check("adjustment gone", adjustmentsOf(ledger).length, 0);
  check("balance equals the bank (no double correction)", totalOf(ledger).toDecimalString(), "820.00");
  check("second run changes nothing", heal(printed, ledger).length, 0);
}

section("self-healing: partly fixed, the adjustment shrinks");
{
  const printed = [...jan(), bank("A", "2025-01-25", "-30", "720")];
  const complete = mirror(printed);
  const without = (amount: string) => (m: LedgerMovement) => m.signedAmount.compareTo(inr(amount)) !== 0;
  let ledger = [...complete.filter(without("-50")).filter(without("-30")), adjustment("A", "2025-01", "-80")];
  check("adjusted total equals bank", totalOf(ledger).toDecimalString(), "720.00");

  ledger = [...ledger, complete.find((m) => !without("-50")(m))!];
  const plan = heal(printed, ledger);
  check("shrinks to -30", plan[0]?.to.toDecimalString(), "-30.00");
  ledger = apply(ledger, plan);
  check("still equals bank", totalOf(ledger).toDecimalString(), "720.00");
  check("still one adjustment", adjustmentsOf(ledger).length, 1);
}

section("never doubled: two adjustments on one month collapse into one");
{
  const printed = jan();
  const base = mirror(printed).filter((m) => m.signedAmount.compareTo(inr("-50")) !== 0);
  const ledger = [...base, adjustment("A", "2025-01", "-50"), adjustment("Z", "2025-01", "-50")];
  const plan = heal(printed, ledger);
  check("one change", plan.length, 1);
  check("the second goes to zero", plan[0]?.to.toDecimalString(), "0.00");
  const healed = apply(ledger, plan);
  check("balance equals bank", totalOf(healed).toDecimalString(), "750.00");
}

section("an adjustment dated after the month's last bank row still settles that month");
{
  const printed = jan(); // last printed row 20 Jan; adjustment dated 31 Jan
  const ledger = [...mirror(printed).filter((m) => m.signedAmount.compareTo(inr("-50")) !== 0), adjustment("A", "2025-01", "-50")];
  const shown = checkAccountHealth({ currency: INR, printed, ledger });
  check("Jan matches", shown.months[0]?.status, "MATCHES");
  check("no off month", shown.firstOffMonth, null);
}

section("undo restores exactly");
{
  // Jan doubled and the user adjusted instead of removing: adjustment +200.
  const printed = [...jan(), ...feb()];
  const doubledCopy = { ...mirror(printed)[1], transactionId: "dup" };
  const original = adjustment("A", "2025-01", "200");
  let ledger = [...mirror(printed), doubledCopy, original];
  check("adjusted: idempotent", heal(printed, ledger).length, 0);

  // Remove the extra copy: the adjustment goes.
  ledger = ledger.filter((m) => m.transactionId !== "dup");
  const afterFix = heal(printed, ledger);
  check("fix removes the adjustment", afterFix[0]?.to.toDecimalString(), "0.00");
  ledger = apply(ledger, afterFix);

  // Undo the fix (restore the copy and the tombstoned adjustment, as invertBatch does).
  ledger = [...ledger, doubledCopy, original];
  check("after undo nothing needs changing", heal(printed, ledger).length, 0);
  check("the adjustment is back at +200", adjustmentsOf(ledger)[0]?.amount.toDecimalString(), "200.00");
  check("balance as before (bank 820 = rows − extra copy + adjustment)", totalOf(ledger).toDecimalString(), "820.00");
}

section("an adjustment touches no income or expense account");
{
  const userId = UserId.from("user-adj");
  const savings = Account.open({ userId, code: AccountCode.parse("Assets:Bank:HDFC"), name: "HDFC", type: AccountType.ASSET, subtype: "BANK" });
  const equity = Account.open({
    userId,
    code: AccountCode.parse("Equity:Adjustments"),
    name: "Balance Adjustments",
    type: AccountType.EQUITY,
    subtype: "ADJUSTMENT",
    isSystem: true,
  });
  const context = {
    userId,
    txnDate: d("2025-01-31"),
    description: "Balance adjustment",
    source: accountRef(equity),
    destination: accountRef(savings),
    txnSource: "IMPORT" as const,
    importBatchId: "A",
    fingerprint: balanceAdjustmentFingerprint("A", "2025-01"),
  };
  const down = BalanceAdjustment.record(context, { amount: inr("-50"), account: accountRef(savings) });
  check("kind", down.kind, "RECONCILIATION");
  const legs = down.postings();
  checkTrue("only the bank and the adjustments account", legs.every((p) => p.accountId.equals(savings.id) || p.accountId.equals(equity.id)));
  const bankLeg = legs.find((p) => p.accountId.equals(savings.id))!;
  check("a negative adjustment credits the bank (balance falls)", bankLeg.isDebit, false);
  const up = BalanceAdjustment.record(context, { amount: inr("50"), account: accountRef(savings) });
  check("a positive adjustment debits the bank", up.postings().find((p) => p.accountId.equals(savings.id))?.isDebit, true);
  throws("zero is refused", () => BalanceAdjustment.record(context, { amount: inr("0"), account: accountRef(savings) }), "zero");
}

done();
