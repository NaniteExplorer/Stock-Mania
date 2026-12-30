/**
 * Account detail transaction filters and sorting (money-pages-v3-redesign §7).
 * Fake transactions carry only what the filter reads; any account works.
 */
import { Currency, Money } from "@/core/money";
import { AccountId, AccountType, type Account } from "@/domain/accounts";
import type { Transaction } from "@/domain/transactions";
import { AccountLedgerFilter } from "@/domain/account-ledger-filter";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
};
const INR = Currency.of("INR");
const me = AccountId.from("00000000-0000-4000-8000-000000000001");
const food = AccountId.from("00000000-0000-4000-8000-000000000002");
const salary = AccountId.from("00000000-0000-4000-8000-000000000003");
const savings = AccountId.from("00000000-0000-4000-8000-000000000004");
const acct = (id: AccountId, name: string, type: AccountType) => ({ id, displayName: name, type }) as unknown as Account;
const byId = new Map([
  [food.value, acct(food, "Food", AccountType.EXPENSE)],
  [salary.value, acct(salary, "Salary", AccountType.INCOME)],
  [savings.value, acct(savings, "Savings", AccountType.ASSET)],
]);
const txn = (date: string, rupees: number, debitMe: boolean, other: AccountId, imported: boolean) =>
  ({
    txnDate: { toISO: () => date },
    context: imported ? { txnSource: "IMPORT" } : { txnSource: "MANUAL" },
    postings: () => [
      { accountId: me, amount: Money.fromMinor(BigInt(rupees * 100), INR), isDebit: debitMe },
      { accountId: other, amount: Money.fromMinor(BigInt(rupees * 100), INR), isDebit: !debitMe },
    ],
  }) as unknown as Transaction;
const all = [
  txn("2026-12-01", 50000, true, salary, true),
  txn("2026-12-05", 400, false, food, true),
  txn("2026-12-09", 1200, false, food, false),
  txn("2026-12-12", 10000, false, savings, true),
];
const f = new AccountLedgerFilter();
const run = (q: Record<string, string>) => f.apply(all, me, INR, byId, f.criteria(q), (a) => a?.displayName ?? "Uncategorised");

check("defaults newest first", run({}).transactions[0] === all[3]);
check("oldest first", run({ sort: "oldest" }).transactions[0] === all[0]);
check("largest first", run({ sort: "largest" }).transactions[0] === all[0]);
check("smallest first", run({ sort: "smallest" }).transactions[0] === all[1]);
check("money in excludes transfers", run({ dir: "in" }).transactions.length === 1);
check("money out excludes transfers", run({ dir: "out" }).transactions.length === 2);
check("transfers only", run({ dir: "transfer" }).transactions.length === 1);
check("category filter", run({ cat: "Food" }).transactions.length === 2);
check("categories listed", run({}).categories.join(",") === "Food,Salary,Savings", run({}).categories.join(","));
check("manual source", run({ src: "manual" }).transactions.length === 1);
check("min amount 1,000", run({ min: "1,000" }).transactions.length === 3);
check("max amount 500.50", run({ max: "500.50" }).transactions.length === 1);
check("bad sort falls back", f.criteria({ sort: "x" }).sort === "newest");
const t = run({ dir: "out" });
check("out total", t.moneyOut.minor === 160000n && t.moneyIn.minor === 0n, t.moneyOut.minor.toString());
if (failures) { console.log(`${failures} FAILED`); process.exit(1); }
console.log("ALL PASS");
