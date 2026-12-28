/** Lent money (lent-money-and-gadgets.md D-LG1): journal-only, FIFO settlement per person. */
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import type { MoneyJournalEntry } from "@/domain/money-journal";
import { lentBook, UNNAMED } from "@/domain/lent-money";
import { check, checkTrue, done, section } from "./harness";

const rs = (r: number) => Money.fromMinor(BigInt(r) * 100n, Currency.INR);
let seq = 0;
const e = (date: string, dir: "IN" | "OUT", r: number, who: string | null, tags: string[] = ["lent"]): MoneyJournalEntry => ({
  id: `l${++seq}`, occurredOn: CalendarDate.parse(date), direction: dir, category: dir === "IN" ? "REFUND_REIMBURSEMENT" : "OTHER_OUT",
  title: "t", counterparty: who, note: null, gross: rs(r), tds: null, otherDeductions: null, net: null, tags,
  postingId: null, incomeStreamId: null, physicalAssetId: null, forWhom: "SELF", beneficiaryName: null, beneficiaryRelation: null,
});

section("FIFO per person");
const book = lentBook([
  e("2026-08-01", "OUT", 10000, "Rishi"), e("2026-08-10", "OUT", 5000, "rishi "), e("2026-08-20", "IN", 12000, "Rishi"),
  e("2026-09-01", "OUT", 3000, "Sunil"), e("2026-09-05", "IN", 3500, "Sunil"),
  e("2026-09-02", "OUT", 2000, null),
  e("2026-09-03", "OUT", 99999, "Rishi", ["major"]), // not lent: ignored
]);
const rishi = book.people.find((p) => p.name === "Rishi")!;
check("names group case- and space-insensitively", rishi.entries.length, 3);
check("pending = lent − repaid", rishi.pending.minor, rs(3000).minor);
check("oldest loan settled first; second loan has 3,000 left", rishi.open.map((l) => l.remaining.minor).join(), String(rs(3000).minor));
check("oldest open loan date is the second loan", rishi.oldestOpenOn?.toISO(), "2026-08-10");
const sunil = book.people.find((p) => p.name === "Sunil")!;
checkTrue("overpaid person has negative pending and nothing open", sunil.pending.isNegative && sunil.open.length === 0 && sunil.oldestOpenOn === null);
checkTrue("blank counterparty is grouped as Unnamed", book.people.some((p) => p.name === UNNAMED));
check("owed sums positive pendings only", book.owed.minor, rs(5000).minor);
check("owed back sums overpayments", book.owedBack.minor, rs(500).minor);
check("untagged entries are ignored", book.lent.minor, rs(20000).minor);
check("people owing come first, largest first", book.people.map((p) => p.name).join(), "Rishi,Unnamed,Sunil");

section("Repayment before loan");
const early = lentBook([e("2026-01-01", "IN", 1000, "A"), e("2026-01-05", "OUT", 1500, "A")]);
check("an early repayment offsets the later loan", early.people[0]!.open[0]!.remaining.minor, rs(500).minor);
done();
