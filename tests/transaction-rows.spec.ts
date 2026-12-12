/** Transaction list projection: plain-word rows, source, day grouping and exact day nets. */
import { Currency, Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { AccountId, type Account } from "@/domain/accounts";
import { Posting, type Transaction } from "@/domain/transactions";
import { categoryName, groupByDay, sourceOf } from "../app/(root)/accounts/[accountId]/transaction-rows";
import { check, done, section } from "./harness";

const inr = Currency.of("INR");
const paise = (n: number) => Money.fromMinor(BigInt(n), inr);
const mine = AccountId.create();
const food = AccountId.create();
const uncategorised = AccountId.create();
const byId = new Map<string, Account>([
  [food.value, { displayName: "Expenses:Food" } as unknown as Account],
  [uncategorised.value, { displayName: "Income:Uncategorized" } as unknown as Account],
]);

let n = 0;
const txn = (date: string, description: string, context: object, ...postings: Posting[]) =>
  ({
    id: { value: `t${++n}` },
    txnDate: CalendarDate.parse(date),
    description,
    isReversal: false,
    context,
    postings: () => postings,
  }) as unknown as Transaction;

const list = [
  txn("2026-12-12", "UPI/P2A/660751820005/NIKHAR BE/UTIB/cadbury/", { txnSource: "IMPORT", importBatchId: "b1" },
    Posting.debit(mine, paise(25010)), Posting.credit(uncategorised, paise(25010))),
  txn("2026-12-12", "Chai stall", { txnSource: "MANUAL" },
    Posting.debit(food, paise(4005)), Posting.credit(mine, paise(4005))),
  txn("2026-12-11", "POS 4321XXXXXX1234 AMAZON PAY 0012345678", { fingerprint: "f" },
    Posting.debit(food, paise(149000)), Posting.credit(mine, paise(149000))),
];

section("source");
check("import batch is statement", sourceOf(list[0]), "statement");
check("manual is manual", sourceOf(list[1]), "manual");
check("fingerprint alone is statement", sourceOf(list[2]), "statement");
check("trade is system", sourceOf(txn("2026-12-01", "x", { txnSource: "TRADE" })), "system");

section("plain words");
check("uncategorised", categoryName(byId.get(uncategorised.value)), "Uncategorised");
check("leaf of a path", categoryName(byId.get(food.value)), "Food");
check("missing account", categoryName(undefined), "Uncategorised");

section("grouping and nets");
const days = groupByDay(list, mine, inr, byId, "2026-12-12");
check("two days", days.length, 2);
check("newest first", days[0].date, "2026-12-12");
check("today label", days[0].label.startsWith("Today"), true);
check("day net exact, signed", days[0].net, "+ ₹210.05");
check("debit day net", days[1].net, "− ₹1,490.00");
check("debit day not coloured as gain", days[1].netIncoming, false);
const first = days[0].rows[0];
check("payee", first.payee, "Nikhar Be");
check("initials", first.initials, "NB");
check("meta has no account path", first.meta, "UPI · Uncategorised · UTIB · …0005");
check("amount unsigned en-IN", first.amount, "₹250.10");
check("incoming", first.incoming, true);
check("raw kept for sheet", first.bankDescription, "UPI/P2A/660751820005/NIKHAR BE/UTIB/cadbury/");
check("manual payee falls back to raw", days[0].rows[1].payee, "Chai stall");
check("card channel word", days[1].rows[0].channel, "Card");

done();
