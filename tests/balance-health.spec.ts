/**
 * Account health check: clean chain, a doubled month that later matches again,
 * a missing row, a month with no printed balance, and two imports overlapping
 * one month.
 */
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { Ordinal } from "@/core/units";
import { checkAccountHealth, endOfDayCheckpoints, type LedgerMovement, type PrintedRow } from "@/domain/balance-health";
import { check, checkTrue, done, section } from "./harness";

const inr = (v: string) => Money.fromRupees(v);
const d = (iso: string) => CalendarDate.parse(iso);
const INR = Currency.of("INR");

let seq = 0;
const bank = (batchId: string, on: string, signed: string, after: string | null, index?: number): PrintedRow => {
  const amount = inr(signed);
  return {
    batchId,
    rowIndex: Ordinal(index ?? seq++),
    date: d(on),
    amount: amount.abs(),
    direction: amount.minor < 0n ? "DEBIT" : "CREDIT",
    balanceAfter: after === null ? null : inr(after),
    description: `row ${on} ${signed}`,
  };
};
const mirror = (rows: PrintedRow[]): LedgerMovement[] =>
  rows.map((row, i) => ({
    transactionId: `t-${row.batchId}-${i}`,
    date: row.date,
    signedAmount: row.direction === "DEBIT" ? row.amount.negated() : row.amount,
    importBatchId: row.batchId,
    description: row.description,
  }));

const jan = [bank("A", "2025-01-01", "1000", "1000"), bank("A", "2025-01-15", "-200", "800")];
const feb = [bank("B", "2025-02-03", "500", "1300"), bank("B", "2025-02-20", "-100", "1200")];
const mar = [bank("C", "2025-03-05", "-300", "900"), bank("C", "2025-03-05", "50", "950")];
const apr = [bank("D", "2025-04-10", "100", "1050")];

section("clean chain");
{
  const printed = [...jan, ...feb, ...mar, ...apr];
  const health = checkAccountHealth({ currency: INR, printed, ledger: mirror(printed) });
  check("no off month", health.firstOffMonth, null);
  check("matches through April", health.matchesThrough, "2025-04");
  checkTrue("every month matches", health.months.every((m) => m.status === "MATCHES"));
  check("no suspects", health.suspects.length, 0);
  check("same-day checkpoints collapse to end of day", Number(health.checkpointCount), 6);
}

section("one doubled month, later months match again");
{
  const printed = [...jan, ...feb, ...mar, ...apr];
  // March's batch C rows were also posted by a second import E (PDF + CSV of the same month).
  const doubled: LedgerMovement = {
    transactionId: "t-E-0", date: d("2025-03-05"), signedAmount: inr("-300"), importBatchId: "E", description: "dup",
  };
  const ledger = [...mirror(printed), doubled];
  const health = checkAccountHealth({ currency: INR, printed: [...printed, bank("E", "2025-03-05", "-300", "900")], ledger });
  check("first off month is March", health.firstOffMonth?.month, "2025-03");
  check("off by -300 (ledger − bank)", health.firstOffMonth?.difference?.toDecimalString(), "-300.00");
  check("gap opened on 5 Mar", health.firstOffMonth?.firstOffOn?.toISO(), "2025-03-05");
  check("matches through Feb", health.matchesThrough, "2025-02");
  check("April reported as matching (damage contained)", health.months.find((m) => m.month === "2025-04")?.status, "MATCHES");
  check("April still carries the offset", health.months.find((m) => m.month === "2025-04")?.carriedDifference?.toDecimalString(), "-300.00");
  check("one suspect", health.suspects.length, 1);
  check("it is doubled", health.suspects[0]?.reason, "DOUBLED");
  check("ledger 2 vs bank 1", [Number(health.suspects[0]?.ledgerCount), Number(health.suspects[0]?.bankCount)], [2, 1]);
  check("two imports supplied it", health.suspects[0]?.fromBatchIds, ["C", "E"]);
  check("March covered by both imports", health.firstOffMonth?.batchIds, ["C", "E"]);
}

section("missing row");
{
  const printed = [...jan, ...feb];
  const ledger = mirror(printed).filter((m) => !(m.date.toISO() === "2025-02-03"));
  const health = checkAccountHealth({ currency: INR, printed, ledger });
  check("Feb is off", health.firstOffMonth?.month, "2025-02");
  check("short by 500", health.firstOffMonth?.difference?.toDecimalString(), "-500.00");
  check("missing suspect", health.suspects.map((s) => [s.reason, s.amount.toDecimalString(), s.direction]), [["MISSING", "500.00", "CREDIT"]]);
}

section("month with no printed balance");
{
  const noBalance = [bank("F", "2025-02-10", "-100", null)];
  const printed = [...jan, ...noBalance, ...mar.map((r) => ({ ...r, balanceAfter: r.balanceAfter!.minus(inr("500")) }))];
  // Jan ends 800; Feb −100 → 700; Mar −300 → 400, +50 → 450.
  const health = checkAccountHealth({ currency: INR, printed, ledger: mirror(printed) });
  check("Feb has no checkpoint", health.months.find((m) => m.month === "2025-02")?.status, "NO_CHECKPOINT");
  check("March still matches", health.months.find((m) => m.month === "2025-03")?.status, "MATCHES");
  check("no off month", health.firstOffMonth, null);
}

section("multiple batches overlapping a month do not double the bank count");
{
  const overlap = [bank("G", "2025-02-03", "500", "1300"), bank("G", "2025-02-20", "-100", "1200")];
  const printed = [...jan, ...feb, ...overlap];
  const health = checkAccountHealth({ currency: INR, printed, ledger: mirror([...jan, ...feb]) });
  check("still clean", health.firstOffMonth, null);
  check("Feb lists both imports", health.months.find((m) => m.month === "2025-02")?.batchIds, ["B", "G"]);
}

section("newest-first statement uses the right end-of-day balance");
{
  const rows = [bank("H", "2025-05-02", "10", "130", 0), bank("H", "2025-05-02", "20", "120", 1), bank("H", "2025-05-01", "100", "100", 2)];
  const points = endOfDayCheckpoints(rows);
  check("end of 2 May is the topmost row", points.map((p) => [p.date.toISO(), p.printed.toDecimalString()]), [["2025-05-01", "100.00"], ["2025-05-02", "130.00"]]);
}

section("D1 regression: a gap that opens and closes inside one month is not off");
{
  const printed = [bank("J", "2025-01-01", "1000", "1000"), bank("J", "2025-01-05", "-100", "900"), bank("J", "2025-01-06", "-50", "850")];
  const ledger = mirror(printed).map((m) => (m.date.toISO() === "2025-01-06" ? { ...m, date: d("2025-01-05") } : m));
  const health = checkAccountHealth({ currency: INR, printed, ledger });
  check("Jan matches", health.months[0]?.status, "MATCHES");
  check("no off month", health.firstOffMonth, null);
  check("no zero difference reported", health.months[0]?.difference, null);
}

section("D2 regression: newest-first file where every row shares one date");
{
  const printed = [bank("K", "2025-04-05", "-10", "90", 0), bank("K", "2025-04-05", "100", "100", 1)];
  const health = checkAccountHealth({ currency: INR, printed, ledger: mirror(printed) });
  check("end of day is 90", endOfDayCheckpoints(printed).map((p) => p.printed.toDecimalString()), ["90.00"]);
  check("Apr matches", health.months[0]?.status, "MATCHES");
  const oldestFirst = [bank("L", "2025-04-05", "100", "100", 0), bank("L", "2025-04-05", "-10", "90", 1)];
  check("oldest-first same-day still 90", endOfDayCheckpoints(oldestFirst).map((p) => p.printed.toDecimalString()), ["90.00"]);
}

section("R2: a missing opening balance is named, not blamed on rows");
{
  const printed = [bank("M", "2025-06-02", "-100", "4900"), bank("M", "2025-06-20", "200", "5100")];
  const health = checkAccountHealth({ currency: INR, printed, ledger: mirror(printed) });
  check("opening missing in Jun", health.openingMissing?.month, "2025-06");
  check("opening amount 5000", health.openingMissing?.amount.toDecimalString(), "5000.00");
  check("not reported as an off month", health.firstOffMonth, null);
  check("no suspects", health.suspects.length, 0);
  const clean = checkAccountHealth({ currency: INR, printed: jan, ledger: mirror(jan) });
  check("recorded opening (0) is not flagged", clean.openingMissing, null);
}

done();
