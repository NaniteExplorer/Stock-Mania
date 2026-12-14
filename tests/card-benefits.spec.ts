import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Money } from "../src/core/money";
import { CalendarDate } from "../src/core/time";
import { loungeStatus, periodContaining, previousPeriod, ageInDays, type BenefitUse, type CardSpend, type LoungeTerm } from "../src/domain/card-catalog";
import { LogBenefitUse, LinkCardProduct } from "../src/app/card-benefits.usecases";
import { UserId } from "../src/core/kernel";
import { AccountId } from "../src/domain/accounts";

const d = (s: string) => CalendarDate.parse(s);
const zero = Money.zero();
const spend = (on: string, rupees: string): CardSpend => ({ on: d(on), amount: Money.fromRupees(rupees) });
const visit = (on: string, key = "lounge:domestic", quantity = 1): BenefitUse => ({ id: on, accountId: "a", benefitKey: key, usedOn: d(on), quantity, note: null });
const gated: LoungeTerm = { scope: "domestic", visits: 4, cycle: "quarterly", spendThresholdInr: 75000, spendThresholdCycle: "quarterly", via: [], notes: null };
const today = d("2026-12-14");

// Periods: calendar quarter, and the preceding one for the spend gate.
assert.equal(periodContaining("quarterly", today)?.from.toString(), "2026-10-01");
assert.equal(periodContaining("quarterly", today)?.through.toString(), "2026-12-31");
assert.equal(previousPeriod("quarterly", today)?.from.toString(), "2026-07-01");
assert.equal(previousPeriod("quarterly", today)?.through.toString(), "2026-09-30");
assert.equal(previousPeriod("quarterly", d("2026-02-10"))?.from.toString(), "2025-10-01");
assert.equal(previousPeriod("monthly", d("2026-03-05"))?.through.toString(), "2026-02-28");
assert.equal(periodContaining("statement", today), null);

// Gate met in Jul–Sep, one visit logged this quarter -> 3 left.
let s = loungeStatus({ term: gated, today, spends: [spend("2026-08-01", "50000"), spend("2026-09-30", "25000"), spend("2026-10-02", "99999")], historyFrom: d("2026-01-01"), uses: [visit("2026-11-01"), visit("2026-09-01")], zero });
assert.equal(s.state, "AVAILABLE");
assert.equal(s.visitsLeft, 3);
assert.equal(s.spent?.toDecimalString(), "75000.00");

// Gate short with complete history -> SPEND_SHORT with the gap.
s = loungeStatus({ term: gated, today, spends: [spend("2026-08-01", "70000")], historyFrom: d("2026-01-01"), uses: [], zero });
assert.equal(s.state, "SPEND_SHORT");
assert.equal(s.shortBy?.toDecimalString(), "5000.00");

// Refunds net off spends.
s = loungeStatus({ term: gated, today, spends: [spend("2026-08-01", "80000"), { on: d("2026-08-05"), amount: Money.fromRupees("-10000") }], historyFrom: d("2026-01-01"), uses: [], zero });
assert.equal(s.state, "SPEND_SHORT");

// Short but history starts mid-window -> never claims ineligibility.
s = loungeStatus({ term: gated, today, spends: [spend("2026-09-20", "1000")], historyFrom: d("2026-09-15"), uses: [], zero });
assert.equal(s.state, "UNKNOWN");
assert.equal(s.shortBy, null);
s = loungeStatus({ term: gated, today, spends: [], historyFrom: null, uses: [], zero });
assert.equal(s.state, "UNKNOWN");

// Partial history even with the gate visibly met -> UNKNOWN (an unseen refund could undo it).
s = loungeStatus({ term: gated, today, spends: [spend("2026-09-20", "80000")], historyFrom: d("2026-09-15"), uses: [], zero });
assert.equal(s.state, "UNKNOWN");

// Quota used up; other scope's visits do not count.
const open: LoungeTerm = { ...gated, visits: 2, spendThresholdInr: null, spendThresholdCycle: null };
s = loungeStatus({ term: open, today, spends: [], historyFrom: null, uses: [visit("2026-10-10", "lounge:domestic", 2), visit("2026-10-11", "lounge:international")], zero });
assert.equal(s.state, "USED_UP");
assert.equal(s.visitsLeft, 0);

// Unlimited, unknown cycle, annual assumption.
s = loungeStatus({ term: { ...open, visits: "unlimited" }, today, spends: [], historyFrom: null, uses: [visit("2026-10-10")], zero });
assert.equal(s.state, "AVAILABLE");
assert.equal(s.visitsLeft, "unlimited");
assert.equal(loungeStatus({ term: { ...open, cycle: "statement" }, today, spends: [], historyFrom: null, uses: [], zero }).state, "UNKNOWN");
assert.equal(loungeStatus({ term: { ...open, cycle: "annual" }, today, spends: [], historyFrom: null, uses: [], zero }).calendarYearAssumed, true);
assert.equal(loungeStatus({ term: { ...gated, spendThresholdCycle: "anniversary" }, today, spends: [], historyFrom: null, uses: [], zero }).state, "UNKNOWN");

assert.equal(ageInDays("2026-07-03", today), 164);
assert.equal(ageInDays(null, today), null);

// Use cases: validation before any write.
const writes: unknown[] = [];
const writer = { link: async (...a: unknown[]) => void writes.push(["link", ...a]), unlink: async (...a: unknown[]) => void writes.push(["unlink", ...a]), logUse: async (...a: unknown[]) => void writes.push(["log", ...a]), removeUse: async () => {} };
const userId = UserId.from("11111111-1111-4111-8111-111111111111");
const accountId = AccountId.from("22222222-2222-4222-8222-222222222222");
const log = new LogBenefitUse(writer);
const base = { userId, accountId, benefitKey: "lounge:domestic", usedOn: "2026-12-01", quantity: 1, note: null, asOf: today };
assert.equal((await log.execute({ ...base, usedOn: "2026-12-20" })).ok, false);
assert.equal((await log.execute({ ...base, usedOn: "2024-01-01" })).ok, false);
assert.equal((await log.execute({ ...base, benefitKey: "spa" })).ok, false);
assert.equal((await log.execute({ ...base, quantity: 0 })).ok, false);
assert.equal((await log.execute({ ...base, usedOn: "not-a-date" })).ok, false);
assert.equal(writes.length, 0);
assert.equal((await log.execute(base)).ok, true);
assert.equal(writes.length, 1);

const link = new LinkCardProduct(writer, (id) => (id === "icici-sapphiro" ? ({ id } as never) : null));
assert.equal((await link.execute({ userId, accountId, productId: "made-up" })).ok, false);
assert.equal((await link.execute({ userId, accountId, productId: "icici-sapphiro" })).ok, true);
assert.equal((await link.execute({ userId, accountId, productId: "" })).ok, true);
assert.deepEqual(writes.slice(1).map((w) => (w as unknown[])[0]), ["link", "unlink"]);

// The committed catalog has the owner's cards, with sources, and no issuer art or colours.
const catalog = JSON.parse(readFileSync("src/infra/card-catalog/catalog.json", "utf8")) as { license: string; cards: { id: string; source: { url: string | null } }[] };
assert.equal(catalog.license, "MIT");
for (const id of ["icici-sapphiro", "icici-amazon-pay", "axis-privilege", "axis-flipkart", "axis-burgundy-private", "icici-emirates-rubyx"]) {
  assert.ok(catalog.cards.some((c) => c.id === id), id);
}
const raw = readFileSync("src/infra/card-catalog/catalog.json", "utf8");
assert.ok(!/logo_path|brand_color|\.svg"/.test(raw));

console.log("card-benefits: ok");

// R2: coverage starts at the first movement, even when the oldest cycle opens with a balance.
{
  const { spendsFrom } = await import("../src/app/card-benefits.usecases");
  const fake = (from: string, opening: string, movements: { on: string; kind: "SPEND" | "REFUND" | "PAYMENT"; amount: string }[]) => ({
    cycle: { from: d(from) }, opening: Money.fromRupees(opening),
    movements: movements.map((m) => ({ on: d(m.on), kind: m.kind, amount: Money.fromRupees(m.amount) })),
  });
  const r = spendsFrom([fake("2026-07-01", "50000", [{ on: "2026-07-20", kind: "SPEND", amount: "100" }, { on: "2026-07-25", kind: "REFUND", amount: "40" }])] as never);
  assert.equal(r.historyFrom?.toString(), "2026-07-20");
  assert.deepEqual(r.spends.map((s) => s.amount.toDecimalString()), ["100.00", "-40.00"]);
  assert.equal(spendsFrom([] as never).historyFrom, null);
}
console.log("card-benefits R2: ok");

// Name-based suggestion for the picker default and the card face (never for benefits).
{
  const { suggestCatalogCard } = await import("../src/domain/card-catalog");
  const all = (JSON.parse(readFileSync("src/infra/card-catalog/catalog.json", "utf8")) as { cards: { id: string; name: string; issuerName: string; status?: string }[] }).cards;
  const guess = (name: string, institution: string | null) => suggestCatalogCard(all, name, institution)?.id ?? null;
  assert.equal(guess("ICICI Saphiro", "ICICI Bank"), "icici-sapphiro", "a typo still matches, and the base card beats the Emirates co-brand");
  assert.equal(guess("Amazon Pay ICICI", "ICICI Bank"), "icici-amazon-pay");
  assert.equal(guess("Flipkart Axis", "Axis"), "axis-flipkart", "the base card beats Super Elite");
  assert.equal(guess("Axis Prestige", "Axis"), null, "no product carries every name token");
  assert.equal(guess("Credit Cards", null), null, "a generic name suggests nothing");
  assert.equal(guess("Flipkart", null), null, "one bare word without an institution: no guess");
  assert.equal(guess("Platinum", null), null, "a generic single word suggests nothing");
}
console.log("card-benefits suggest: ok");
