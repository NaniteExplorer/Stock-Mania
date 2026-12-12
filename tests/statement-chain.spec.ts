/**
 * Statement chain engine: residual, row breaks, chain links on printed balances,
 * the derived reconciliation entry that vanishes on a corrected re-import, the
 * duplicate key, and the reader factory / generic CSV strategy.
 */
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { Ordinal, Ratio } from "@/core/units";
import {
  buildChain, checkStatement, dedupeKeys, newRows, usableReference,
  type StatementRow, type StatementSummary,
} from "@/domain/statement-chain";
import { GenericCsvReader, ReaderFactory, parseAmount, splitCsvLine, type StatementReader } from "@/infra/statement-readers";
import { check, checkTrue, done, section, throws } from "./harness";

const inr = (v: string) => Money.fromRupees(v);
const d = (iso: string) => CalendarDate.parse(iso);
const row = (on: string, amount: string, after: string | null, ref: string | null = null): StatementRow =>
  ({ date: d(on), signedAmount: inr(amount), balanceAfter: after === null ? null : inr(after), bankReference: ref });
const stmt = (id: string, start: string, end: string, open: string, close: string, rows: StatementRow[], version = 1): StatementSummary =>
  ({ id, version: Ordinal(version), periodStart: d(start), periodEnd: d(end), openingPrinted: inr(open), closingPrinted: inr(close), rows });

const jan = stmt("jan", "2025-01-01", "2025-01-31", "1000.00", "1500.00", [row("2025-01-05", "700.00", "1700.00"), row("2025-01-20", "-200.00", "1500.00")]);
const feb = stmt("feb", "2025-02-01", "2025-02-28", "1500.00", "1450.25", [row("2025-02-03", "-49.75", "1450.25")]);
const marBad = stmt("mar", "2025-03-01", "2025-03-31", "1450.25", "2000.00", [row("2025-03-10", "500.00", "1950.25")], 1);
const marFixed = stmt("mar", "2025-03-01", "2025-03-31", "1450.25", "2000.00", [row("2025-03-10", "500.00", "1950.25"), row("2025-03-29", "49.75", "2000.00")], 2);
const apr = stmt("apr", "2025-04-01", "2025-04-30", "2000.00", "2100.00", [row("2025-04-02", "100.00", "2100.00")]);

section("one statement");
{
  const c = checkStatement(jan);
  checkTrue("clean statement is clean", c.clean);
  check("residual zero", c.residual.minor, 0n);
  check("rows total exact", c.rowsTotal.minor, 50000n);
}
{
  const c = checkStatement(marBad);
  check("unexplained residual is the missing ₹49.75", c.residual.minor, 4975n);
  check("no row break when printed balances agree", c.rowBreaks.length, 0);
  check("reconciliation entry carries the residual", c.reconciliation.minor, 4975n);
  check("dated on the last day", c.reconciliationDate.toISO(), "2025-03-31");
}
{
  const misread = stmt("x", "2025-01-01", "2025-01-31", "1000.00", "1500.00", [row("2025-01-05", "70.00", "1700.00"), row("2025-01-20", "-200.00", "1500.00")]);
  const c = checkStatement(misread);
  check("misread row is reported at its index", c.rowBreaks[0]?.index, 0);
  check("one break, not cascaded", c.rowBreaks.length, 1);
  check("a row break is never plugged", c.reconciliation.minor, 0n);
  checkTrue("not clean", !c.clean);
}
throws("period ending before start is refused", () => checkStatement(stmt("y", "2025-02-01", "2025-01-01", "0", "0", [])), "ends before");

section("chain");
{
  const r = buildChain([apr, marBad, jan, feb]);
  check("ordered by period", r.links.map((l) => l.statement.id).join(","), "jan,feb,mar,apr");
  checkTrue("april still links on march's printed closing", r.links[3]!.linked);
  check("verified through stops before the unexplained month", r.verifiedThrough?.toISO(), "2025-02-28");
  check("unexplained total", r.unexplainedTotal.minor, 4975n);
  check("auto-postable excludes the mismatch", r.autoPostable.join(","), "jan,feb,apr");
}
{
  const r = buildChain([jan, feb, marBad, marFixed, apr]);
  check("corrected re-import supersedes v1", r.links.length, 4);
  check("reconciliation vanishes at ₹0", r.unexplainedTotal.minor, 0n);
  check("verified through the whole chain", r.verifiedThrough?.toISO(), "2025-04-30");
  check("all auto-postable", r.autoPostable.length, 4);
}
{
  const r = buildChain([jan, apr]);
  check("missing months are a gap", r.gaps, 1);
  check("gap days", r.links[1]!.gapDays, 59);
  checkTrue("gap is not linked", !r.links[1]!.linked);
  check("gap makes no opening difference", r.links[1]!.openingDifference.minor, 0n);
  check("gap is not plugged", r.unexplainedTotal.minor, 0n);
}
{
  const febWrongOpen = stmt("feb", "2025-02-01", "2025-02-28", "1400.00", "1350.25", [row("2025-02-03", "-49.75", "1350.25")]);
  const r = buildChain([jan, febWrongOpen]);
  check("contiguous opening mismatch is a chain break", r.breaks, 1);
  check("opening difference", r.links[1]!.openingDifference.minor, -10000n);
  check("chain break not auto-posted", r.autoPostable.join(","), "jan");
}
{
  const overlap = stmt("o", "2025-01-15", "2025-02-15", "1700.00", "1450.25", []);
  const r = buildChain([jan, overlap]);
  checkTrue("overlap flagged", r.links[1]!.overlapsPrevious);
}
check("empty chain", buildChain([]).verifiedThrough, null);

section("duplicates");
{
  const a = [row("2025-01-05", "700.00", "1700.00"), row("2025-01-06", "-5.00", null, "UTR 123"), row("2025-01-07", "-1.00", null), row("2025-01-07", "-1.00", null)];
  const keys = dedupeKeys("acc", a);
  check("identical balance-less rows stay distinct", new Set(keys).size, 4);
  const sameFromCsv = [row("2025-01-05", "700.00", "1700.00"), row("2025-01-06", "-5.00", "1695.00", "utr123")];
  check("same rows from another file are already held", newRows("acc", sameFromCsv, new Set(keys)).length, 0);
  check("different account is new", newRows("other", sameFromCsv, new Set(keys)).length, 2);
}

section("readers");
{
  const csv = new GenericCsvReader({ id: "demo", date: "Txn Date", dateFormat: "DD/MM/YYYY", debit: "Debit", credit: "Credit", balance: "Balance", reference: "Ref" });
  const lines = [
    "Statement of account",
    "Txn Date,Description,Ref,Debit,Credit,Balance",
    '05/01/2025,"Salary, Jan",S1,,"700.00","1,700.00"',
    "20/01/2025,Rent,R1,200.00,,1500.00",
    ",Closing,,,,",
  ];
  const source = { fileName: "jan.csv", format: "csv" as const, lines };
  const read = csv.read(source);
  check("opening derived from first printed balance", read.openingPrinted.minor, 100000n);
  check("closing is last printed balance", read.closingPrinted.minor, 150000n);
  check("debit is negative", read.rows[1]!.signedAmount.minor, -20000n);
  check("quoted comma cell", splitCsvLine('a,"b, c",d')[1], "b, c");
  checkTrue("read statement is clean", checkStatement({ id: "r", version: Ordinal(1), ...read }).clean);
  throws("over-precise amount refused", () => parseAmount("1.005", "t"), "not an exact amount");

  const factory = new ReaderFactory([csv]);
  check("factory picks the csv reader", factory.pick(source).id, "csv:demo");
  throws("unknown layout refused", () => factory.pick({ ...source, lines: ["a,b"] }), "not recognised");
  const twin: StatementReader = { id: "twin", formats: ["csv"], detect: () => Ratio(0.6), read: () => read };
  throws("near tie refused", () => new ReaderFactory([csv, twin]).pick(source), "pick the bank");
  const broken: StatementReader = { id: "broken", formats: ["csv"], detect: () => { throw new Error("x"); }, read: () => read };
  check("a throwing detect scores zero", new ReaderFactory([csv, broken]).pick(source).id, "csv:demo");
  // QA regressions (D1–D5)
  const ph = [row("2025-01-02", "-10.00", null, "-"), row("2025-01-05", "-10.00", null, "-")];
  check("D1 placeholder references never merge rows", newRows("a", ph, new Set()).length, 2);
  check("D1 placeholder reference ignored", usableReference("NA"), null);
  const febCsv = csv.read({ fileName: "feb.csv", format: "csv", lines: ["Txn Date,Description,Ref,Debit,Credit,Balance", "02/02/2025,Tea,T1,10.00,,1490.00"] });
  const janSum = { id: "j", version: Ordinal(1), ...read };
  const febSum = { id: "f", version: Ordinal(1), ...febCsv };
  check("D2 CSV period snaps to the month", read.periodStart.toISO() + ".." + read.periodEnd.toISO(), "2025-01-01..2025-01-31");
  checkTrue("D2 consecutive CSV months chain", buildChain([janSum, febSum]).links[1]!.linked);
  const desc = csv.read({ fileName: "d.csv", format: "csv", lines: [lines[1]!, lines[3]!, lines[2]!] });
  check("D3 newest-first opening", desc.openingPrinted.minor, 100000n);
  check("D3 newest-first closing", desc.closingPrinted.minor, 150000n);
  const a7: StatementReader = { id: "a7", formats: ["csv"], detect: () => Ratio(0.7), read: () => read };
  const a6: StatementReader = { id: "a6", formats: ["csv"], detect: () => Ratio(0.6), read: () => read };
  check("D4 a 0.1 lead is not a tie", new ReaderFactory([a6, a7]).pick(source).id, "a7");
  throws("D5 two signs refused", () => parseAmount("-100Dr", "t"), "two signs");
  check("D5 lowercase dr is a debit", parseAmount("100.00dr", "t")?.minor, -10000n);
  check("D5 cr is a credit", parseAmount("5cr", "t")?.minor, 500n);
  throws("duplicate reader ids refused", () => new ReaderFactory([csv, csv]), "Duplicate");
}

done();
