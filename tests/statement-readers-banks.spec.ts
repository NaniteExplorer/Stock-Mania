/**
 * Bank PDF readers (amendment 12f): HDFC, Axis, Jio Payments Bank.
 *
 * Synthetic fixtures below are invented — no real names, accounts or narrations.
 * Real statements, when present, are read from `_samples/` (gitignored) at run
 * time, in memory only; nothing derived from them is written anywhere, and only
 * the summary figures are asserted.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Money } from "@/core/money";
import { Ordinal } from "@/core/units";
import { buildChain, dedupeKeys, newRows, trimOverlap, type StatementSummary } from "@/domain/statement-chain";
import {
  BANK_PDF_READERS, ReaderFactory, amountCandidates, openPdf, resolveAmount,
  type ReadStatement, type StatementSource,
} from "@/infra/statement-readers";
import { check, checkTrue, done, section, throws } from "./harness";

const inr = (v: string) => Money.fromRupees(v);
const src = (fileName: string, lines: string[]): StatementSource => ({ fileName, format: "pdf", lines });
const factory = new ReaderFactory(BANK_PDF_READERS);
const read = (s: StatementSource) => factory.pick(s).read(s);
const minor = (m: Money) => m.minor;
const debits = (r: ReadStatement) => r.rows.filter((x) => x.signedAmount.isNegative);
const credits = (r: ReadStatement) => r.rows.filter((x) => x.signedAmount.isPositive);
const sum = (rows: ReadStatement["rows"]) => Money.total(rows.map((x) => x.signedAmount.abs())).minor;
const asSummary = (id: string, r: ReadStatement): StatementSummary => ({
  id, version: Ordinal(1), periodStart: r.periodStart, periodEnd: r.periodEnd,
  openingPrinted: r.openingPrinted, closingPrinted: r.closingPrinted, rows: r.rows,
});

/* ═══ Synthetic fixtures (invented) ═════════════════════════════════════ */

const HDFC = [
  "HDFC BANK Ltd. Page No .: 1 Statement of account",
  "MR TEST CUSTOMER",
  "Statement From : 01/05/2026 To : 31/05/2026",
  "Date Narration Chq./Ref.No. Value Dt Withdrawal Amt. Deposit Amt. Closing Balance",
  "03/05/26 NEFT CR-TESTBANK-ALPHA 0000123456789012 03/05/26 10,000.00 10,000.00",
  "TRADERS-SALARY MAY",
  "05/05/26 UPI-SAMPLE STORE-PAY 0000512345678901 06/05/26 1,250.50 8,749.50",
  "HDFC BANK LIMITED",
  "*Closing balance includes funds earmarked for hold",
  "Page No .: 2",
  "MR TEST CUSTOMER",
  "Date Narration Chq./Ref.No. Value Dt Withdrawal Amt. Deposit Amt. Closing Balance",
  "-GROCERIES",
  "31/05/26 INTEREST PAID TILL 31-MAY-2026 0000000000000000 31/05/26 12.34 8,761.84",
  "STATEMENT SUMMARY :-",
  "Opening Balance Dr Count Cr Count Debits Credits Closing Bal",
  "0.00 1 2 1,250.50 10,012.34 8,761.84",
  "HDFC BANK LIMITED",
];

const AXIS_DEC = [
  "AXIS BANK",
  "Statement of Account for the period (From : 01-12-2025 To : 31-12-2025)",
  "Tran Date Chq No Particulars Debit Credit Balance Init.Br",
  "OPENING BALANCE .00",
  "02-12-2025 UPI/P2A/111111/ALPHA 5,000.00 5,000.00 101",
  "10-12-2025 123456 CHQ DEP-CLEARING 2,000.00 7,000.00 202",
  "15-12-2025 CASH-AXIS 300.00 6,700.00 101",
  "15-12-2025 CASH-AXIS-RVSL 300.00 7,000.00 101",
  "20-12-2025 INT.PD .01 7,000.01 101",
  "Page 1 of 2",
  "30-12-2025 UPI/P2M/222222/SAMPLE 100.00 6,900.01 101",
  "SHOP",
  "31-12-2025 UPI/P2A/333333/BETA 400.00 7,300.01 101",
  "TRANSACTION TOTAL 400.00 7,700.01",
  "CLOSING BALANCE 7,300.01",
];

const AXIS_JAN = [
  "AXIS BANK",
  "Statement of Account for the period (From : 30-12-2025 To : 31-01-2026)",
  "Tran Date Chq No Particulars Debit Credit Balance Init.Br",
  "OPENING BALANCE 7,000.01",
  "30-12-2025 UPI/P2M/222222/SAMPLE 100.00 6,900.01 101",
  "SHOP",
  "31-12-2025 UPI/P2A/333333/BETA 400.00 7,300.01 101",
  "05-01-2026 NEFT/TEST/OUTWARD 1,000.00 6,300.01 101",
  "TRANSACTION TOTAL 1,100.00 400.00",
  "CLOSING BALANCE 6,300.01",
];

const JIO = [
  "Jio Payments Bank Ltd.",
  "Account Statement",
  "Statement for account number 0000 from March 01, 2026 to March 31, 2026 (Currency: INR)",
  "OPENING",
  "TOTAL",
  "TOTAL",
  "NO. OF",
  "NO. OF",
  "0.00 72.15 1,01,040.00 3 2 1,00,967.85",
  "02-Mar-2026 02-Mar-2026 UPI/CR/1111/TEST",
  "SENDER/Payment",
  "0.00 1,01,000.00 1,01,000.00",
  "05-Mar-2026 06-Mar-2026 UPI/DR/2222/Snackshop40.00 0.00 1,00,960.00",
  "07-Mar-2026 07-Mar-2026 UPI REV/2222 0.00 40.00 1,01,000.00",
  "31-Mar-2026 31-Mar-2026 Account Maintenance Fee Mar-2026 to May202629.50 0.00 1,00,970.50",
  "31-Mar-2026 31-Mar-2026 cgst on fee 2.65 0.00 1,00,967.85",
  "Account opening date: 01-Mar-2026",
  "Legend for transactions in your account statement:",
];

section("detection");
check("HDFC picked", factory.pick(src("h.pdf", HDFC)).id, "hdfc-pdf@2026");
check("Axis picked", factory.pick(src("a.pdf", AXIS_DEC)).id, "axis-pdf@2025");
check("Jio picked", factory.pick(src("j.pdf", JIO)).id, "jio-payments-pdf@2026");
throws("unknown layout refused", () => factory.pick(src("x.pdf", ["Some Other Bank", "Date Amount"])), "not recognised");

section("amount resolution");
check("glued amount candidates longest first", amountCandidates("May202629.50").map((c) => c.amount.minor).join(","), "20262950,262950,62950,2950,950,50");
check("glued fee resolves to 29.50", resolveAmount(inr("100"), inr("70.50"), "May202629.50")?.signed.minor, -2950n);
check("glued rest is narration", resolveAmount(inr("100"), inr("70.50"), "May202629.50")?.rest, "May2026");
check("indian grouping credit", resolveAmount(inr("0"), inr("250881.17"), "2,50,881.17")?.signed.minor, 25088117n);
check("bare fraction", resolveAmount(inr("1"), inr("1.01"), ".01")?.signed.minor, 1n);
check("no fit is null", resolveAmount(inr("1"), inr("5"), "3.00"), null);

section("HDFC");
{
  const r = read(src("h.pdf", HDFC));
  check("period start from header, before first row", r.periodStart.toISO(), "2026-05-01");
  check("period end", r.periodEnd.toISO(), "2026-05-31");
  check("opening", minor(r.openingPrinted), 0n);
  check("closing", minor(r.closingPrinted), 876184n);
  check("rows (header/footer/summary skipped)", r.rows.length, 3);
  check("dr count", debits(r).length, 1);
  check("cr count", credits(r).length, 2);
  check("debits", sum(debits(r)), 125050n);
  check("credits", sum(credits(r)), 1001234n);
  check("wrapped narration joined", r.rows[0]!.narration, "NEFT CR-TESTBANK-ALPHA TRADERS-SALARY MAY");
  check("narration wrapped across page break", r.rows[1]!.narration, "UPI-SAMPLE STORE-PAY -GROCERIES");
  check("reference", r.rows[0]!.bankReference, "0000123456789012");
  check("value date differs", r.rows[1]!.valueDate?.toISO(), "2026-05-06");
  throws("count mismatch refused", () => read(src("h.pdf", HDFC.map((l) => l.replace("0.00 1 2", "0.00 2 2")))), "debit count");
  throws("bad running balance refused with the row named",
    () => read(src("h.pdf", HDFC.map((l) => l.replace("1,250.50 8,749.50", "1,250.50 8,749.00")))), "row 2");
}

section("Axis");
{
  const r = read(src("a.pdf", AXIS_DEC));
  check("opening .00", minor(r.openingPrinted), 0n);
  check("rows exclude OPENING/TOTAL/CLOSING", r.rows.length, 7);
  check("debits", sum(debits(r)), 40000n);
  check("credits", sum(credits(r)), 770001n);
  check("closing", minor(r.closingPrinted), 730001n);
  check("cheque number is the reference", r.rows[1]!.bankReference, "123456");
  check("reversal pair nets to zero", r.rows[2]!.signedAmount.plus(r.rows[3]!.signedAmount).minor, 0n);
  check("init.br not read as money", r.rows[0]!.narration, "UPI/P2A/111111/ALPHA");
  check("narration continues after page furniture", r.rows[5]!.narration, "UPI/P2M/222222/SAMPLE SHOP");
  throws("total mismatch refused", () => read(src("a.pdf", AXIS_DEC.map((l) => l.replace("TOTAL 400.00", "TOTAL 401.00")))), "total debits");
}

section("Axis overlap through statement-chain");
{
  const dec = read(src("dec.pdf", AXIS_DEC));
  const jan = read(src("jan.pdf", AXIS_JAN));
  const held = new Set(dedupeKeys("acct", dec.rows));
  const fresh = newRows("acct", jan.rows, held);
  check("overlapping 30–31 Dec rows dedupe to one copy", fresh.length, 1);
  const trimmed = trimOverlap(asSummary("jan", jan), asSummary("dec", dec));
  check("trimmed opening = Dec printed closing", minor(trimmed.openingPrinted), minor(dec.closingPrinted));
  const chain = buildChain([asSummary("dec", dec), trimmed]);
  checkTrue("chain links", chain.links.every((l) => l.linked));
  check("no breaks", chain.breaks, 0);
  check("verified through Jan", chain.verifiedThrough?.toISO(), "2026-01-31");
}

section("QA repairs (D1, D2, R4)");
{
  throws("D1: Axis without TRANSACTION TOTAL / CLOSING BALANCE refused",
    () => read(src("a.pdf", AXIS_DEC.filter((l) => !/TRANSACTION TOTAL|CLOSING BALANCE/.test(l)))), "summary not found");
  throws("D1: Jio without its summary line refused",
    () => read(src("j.pdf", JIO.filter((l) => !l.startsWith("0.00 72.15")))), "summary not found");
  const r = read(src("j.pdf", JIO));
  check("D2: credit narration drops the unused column's 0.00", r.rows[2]!.narration, "UPI REV/2222");
  check("D2: money unchanged", r.rows[2]!.signedAmount.minor, 4000n);
  checkTrue("D2: no narration ends in 0.00", r.rows.every((x) => !/ 0\.00$/.test(x.narration ?? "")));
  // R4: the later file holds a 31 Dec row the earlier file was cut before.
  const dec = read(src("dec.pdf", AXIS_DEC));
  const extra = AXIS_JAN.flatMap((l) => l.startsWith("05-01-2026")
    ? ["31-12-2025 UPI/P2A/444444/LATE 50.00 7,350.01 101", "05-01-2026 NEFT/TEST/OUTWARD 1,000.00 6,350.01 101"] : [l])
    .map((l) => l.replace("TOTAL 1,100.00 400.00", "TOTAL 1,100.00 450.00").replace("CLOSING BALANCE 6,300.01", "CLOSING BALANCE 6,350.01"));
  const jan = read(src("jan.pdf", extra));
  const trimmed = trimOverlap(asSummary("jan", jan), asSummary("dec", dec));
  check("R4: boundary-day row the earlier file lacked is kept", trimmed.rows.length, 2);
  check("R4: kept row is the late 31 Dec one", trimmed.rows[0]!.signedAmount.minor, 5000n);
  checkTrue("R4: chain still links on printed balances", buildChain([asSummary("dec", dec), trimmed]).links.every((l) => l.linked && l.check.clean));
}

section("Jio Payments Bank");
{
  const r = read(src("j.pdf", JIO));
  check("rows", r.rows.length, 5);
  check("dr count", debits(r).length, 3);
  check("cr count", credits(r).length, 2);
  check("glued UPI amount", r.rows[1]!.signedAmount.minor, -4000n);
  check("glued narration kept", r.rows[1]!.narration, "UPI/DR/2222/Snackshop");
  check("glued fee resolved by balance", r.rows[3]!.signedAmount.minor, -2950n);
  check("value date ≠ txn date", r.rows[1]!.valueDate?.toISO(), "2026-03-06");
  check("closing", minor(r.closingPrinted), 10096785n);
  throws("unresolvable row refused, named", () => read(src("j.pdf", JIO.map((l) => l.replace("1,00,970.50", "1,00,971.50")))), "row 4");
}

/* ═══ Real statements (optional, in memory only) ════════════════════════ */

interface Expected { opening: string; closing: string; dr: string; cr: string; drCount?: number; crCount?: number }
const EXPECTED: Record<string, Expected> = {
  "hdfc-pdf@2026|2026-05-01": { opening: "0.00", dr: "386848.00", cr: "509611.70", closing: "122763.70", drCount: 15, crCount: 17 },
  "axis-pdf@2025|2025-05-01": { opening: "0.00", dr: "789327.33", cr: "826927.25", closing: "37599.92" },
  "axis-pdf@2025|2025-12-30": { opening: "37889.92", dr: "1104277.51", cr: "1111795.19", closing: "45407.60" },
  "jio-payments-pdf@2026|2022-07-06": { opening: "0.00", dr: "250881.17", cr: "262261.76", closing: "11380.59", drCount: 1205, crCount: 490 },
};

async function realFiles(): Promise<void> {
  section("real statements in _samples/");
  const dir = process.env.STATEMENT_SAMPLES_DIR ?? "_samples";
  const pdfs = existsSync(dir) ? readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".pdf")) : [];
  if (pdfs.length === 0) {
    console.log("SKIP  _samples/ has no PDFs — real-file checks pending (synthetic checks above still ran).");
    return;
  }
  const seen: Record<string, ReadStatement> = {};
  for (const [i, file] of pdfs.entries()) {
    const label = `sample ${i + 1}`; // never print file names: they may carry personal data
    const opened = await openPdf(new Uint8Array(readFileSync(join(dir, file))), process.env.STATEMENT_SAMPLES_PASSWORD || undefined);
    if (opened.state !== "open") { console.log(`SKIP  ${label}: locked (${opened.state})`); continue; }
    const s = src(label, opened.lines);
    let r: ReadStatement;
    try { r = read(s); } catch (e) { check(`${label} reads`, (e as Error).message, "a clean read"); continue; }
    const key = `${r.readerId}|${r.periodStart.toISO()}`;
    check(`${label}: rows whose narration ends in a placeholder 0.00`, r.rows.filter((x) => / 0\.00$/.test(x.narration ?? "")).length, 0);
    const want = EXPECTED[key];
    if (!want) { console.log(`PASS  ${label}: ${key} read cleanly with its own balance/summary self-check (${r.rows.length} rows; no expected figures on file)`); continue; }
    seen[key] = r;
    check(`${key} opening`, minor(r.openingPrinted), minor(inr(want.opening)));
    check(`${key} debits`, sum(debits(r)), minor(inr(want.dr)));
    check(`${key} credits`, sum(credits(r)), minor(inr(want.cr)));
    check(`${key} closing`, minor(r.closingPrinted), minor(inr(want.closing)));
    if (want.drCount !== undefined) check(`${key} dr count`, debits(r).length, want.drCount);
    if (want.crCount !== undefined) check(`${key} cr count`, credits(r).length, want.crCount);
  }
  const a = seen["axis-pdf@2025|2025-05-01"];
  const b = seen["axis-pdf@2025|2025-12-30"];
  if (a && b) {
    const overlap = b.rows.filter((x) => !x.date.isAfter(a.periodEnd)).length;
    const fresh = newRows("acct", b.rows, new Set(dedupeKeys("acct", a.rows)));
    check("real Axis overlap dedupes to one copy", fresh.length, b.rows.length - overlap);
    const chain = buildChain([asSummary("a", a), trimOverlap(asSummary("b", b), asSummary("a", a))]);
    checkTrue("real Axis chain links", chain.links.every((l) => l.linked));
  }
}

realFiles().then(() => done());
