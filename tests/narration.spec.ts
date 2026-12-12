/** Narration display parser — vectors from `_architecture/requirements/transaction-list-redesign.md`. */
import { initialsOf, parseNarration, payeeLabel } from "@/domain/narration";
import { check, checkTrue, done, section } from "./harness";

type Row = [string, string, string | null, string | null, string | null, string | null, string | null];
const vectors: Row[] = [
  ["UPI/P2A/660751820005/NIKHAR BE/UTIB/cadbury/", "UPI", "P2A", "Nikhar Be", "UTIB", "660751820005", "cadbury"],
  ["UPI/P2M/412345678901/SWIGGY/HDFC/Payment/", "UPI", "P2M", "Swiggy", "HDFC", "412345678901", "Payment"],
  ["UPI-RAHUL SHARMA-rahul@okaxis-UTIB0000123-412398765432-lunch", "UPI", null, "Rahul Sharma", "UTIB", "412398765432", "lunch"],
  ["IMPS/P2A/512312345678/ANITA ROY/SBIN", "IMPS", "P2A", "Anita Roy", "SBIN", "512312345678", null],
  ["MMT/IMPS/512312345678/ANITA ROY/SBIN", "IMPS", null, "Anita Roy", "SBIN", "512312345678", null],
  ["NEFT/N345123456789/ACME PAYROLL PVT LTD", "NEFT", null, "Acme Payroll Pvt Ltd", null, "N345123456789", null],
  ["NEFT-HDFCN52023121234567-ACME PAYROLL", "NEFT", null, "Acme Payroll", "HDFC", "HDFCN52023121234567", null],
  ["RTGS/UTIBR52023121200012/BUILDER CO", "RTGS", null, "Builder Co", "UTIB", "UTIBR52023121200012", null],
  ["BRN-SI RD 1234 INSTALMENT", "SI", null, "Rd 1234 Instalment", null, null, null],
  ["NACH/DR/ICICI PRU LIFE/UTIB7000123456", "NACH", "DR", "Icici Pru Life", null, "UTIB7000123456", null],
  ["PPF DEPOSIT 12345", "PPF", null, "PPF", null, null, null],
  ["ATM WDL/S1AW001234/MG ROAD BLR", "ATM", null, "Cash withdrawal", null, "S1AW001234", "Mg Road Blr"],
  ["POS 4321XXXXXX1234 AMAZON PAY 0012345678", "POS", null, "Amazon Pay", null, null, null],
  ["Opening balance", "OTHER", null, null, null, null, null],
];

section("every documented vector parses");
for (const [raw, channel, subtype, counterparty, bankCode, reference, note] of vectors) {
  const p = parseNarration(raw);
  check(`${raw} channel`, p.channel, channel);
  check(`${raw} subtype`, p.subtype, subtype);
  check(`${raw} counterparty`, p.counterparty, counterparty);
  check(`${raw} bank`, p.bankCode, bankCode);
  check(`${raw} reference`, p.reference, reference);
  check(`${raw} note`, p.note, note);
}

section("fallbacks never throw");
check("unknown keeps raw as payee", payeeLabel(parseNarration("Opening balance")), "Opening balance");
check("empty input", payeeLabel(parseNarration("")), "Untitled entry");
check("whitespace collapsed", parseNarration("  UPI/P2A/660751820005/A  B/UTIB/x ").counterparty, "A B");
check("interest", payeeLabel(parseNarration("INT.PD 01-12-2026")), "Interest");
check("cheque ref", parseNarration("CHQ DEP 123456 CLEARING").reference, "123456");
for (const odd of ["/", "UPI/", "UPI//", "NEFT", "-", "ÀÉÎ ☃", "x".repeat(5000), null as unknown as string]) {
  let ok = true;
  try {
    payeeLabel(parseNarration(odd));
  } catch {
    ok = false;
  }
  checkTrue(`never throws on ${String(odd).slice(0, 12)}`, ok);
}
checkTrue("long raw truncated", payeeLabel(parseNarration("Z".repeat(200))).length <= 60);

section("initials");
check("two words", initialsOf("Nikhar Be"), "NB");
check("one word", initialsOf("Swiggy"), "SW");
check("no letters", initialsOf("—"), "#");

done();
