/**
 * Wallet sync: pure diff engine + the Wallet source strategy (synthetic data only).
 */
import { check, checkDeep, checkTrue, done, section } from "./harness";
import { holdRemovals, planSync, walletLocalDate, type WalletAccount, type WalletRecord } from "../src/domain/wallet-sync";
import { walletFingerprint, walletSource } from "../src/infra/statement-readers/wallet-source";
import { PULL_SOURCES, pullSourceFor } from "../src/infra/statement-readers/factory";

const KA = "11111111-1111-4111-8111-111111111111"; // Kosh bank
const KB = "22222222-2222-4222-8222-222222222222"; // Kosh cash
const OPEN = "33333333-3333-4333-8333-333333333333";

const account = (id: string, initial = "0.00"): WalletAccount => ({
  id, name: `Acc ${id}`, accountType: "General", archived: false, currencyCode: "INR",
  initial, currentBalance: "0.00", creditBalance: null, balanceMode: null,
});
const rec = (over: Partial<WalletRecord> & { id: string }): WalletRecord => ({
  accountId: "wa", note: "Tea", amount: "-20.00", currencyCode: "INR",
  recordDate: "2026-03-01T06:00:00.000Z", recordType: "expense", categoryName: "Food",
  updatedAt: "2026-03-01T06:00:00.000Z", transfer: null, ...over,
});
const mapping = new Map([["wa", KA], ["wb", KB]]);
const accounts = [account("wa"), account("wb"), account("wc")];

section("new records");
{
  const plan = planSync({ accounts, records: [rec({ id: "r1" }), rec({ id: "r2", amount: "500.00", recordType: "income", categoryName: "Salary" })] }, [], mapping);
  check("two creates", plan.create.length, 2);
  check("externalId", plan.create[0].externalId, "wallet:r1");
  checkDeep("expense counter is category", plan.create[0].counter, { via: "category", categoryName: "Food" });
  check("narration joins note and category", plan.create[0].narration, "Tea · Food");
}

section("IST date");
check("late UTC evening is next IST day", walletLocalDate("2026-03-01T20:00:00.000Z"), "2026-03-02");

section("unchanged / edited / deleted");
{
  const first = planSync({ accounts, records: [rec({ id: "r1" }), rec({ id: "r2" , note: "Bus"})] }, [], mapping);
  const local = first.create.map((entry, i) => ({ externalId: entry.externalId, transactionId: `t${i}`, signature: entry.signature }));
  const same = planSync({ accounts, records: [rec({ id: "r1" }), rec({ id: "r2", note: "Bus" })] }, local, mapping);
  check("no change → nothing to do", same.create.length + same.replace.length + same.remove.length, 0);
  check("unchanged counted", same.unchanged, 2);
  const edited = planSync({ accounts, records: [rec({ id: "r1", amount: "-25.00", updatedAt: "2026-03-02T00:00:00Z" })] }, local, mapping);
  check("edit → replace", edited.replace.length, 1);
  check("replace keeps old txn id", edited.replace[0].old.transactionId, "t0");
  check("deleted r2 → remove", edited.remove.map((entry) => entry.externalId).join(), "wallet:r2");
  const touched = planSync({ accounts, records: [rec({ id: "r1", updatedAt: "2026-04-01T00:00:00Z" }), rec({ id: "r2", note: "Bus" })] }, local, mapping);
  check("updatedAt newer → replace (default signature)", touched.replace.length, 1);
}

section("transfers");
{
  const out = rec({ id: "x1", accountId: "wa", amount: "-1000.00", categoryName: null, note: "Top-up",
    transfer: { transferId: "T1", mirrorRecordId: "x2", mirrorAccountId: "wb" } });
  const inn = rec({ id: "x2", accountId: "wb", amount: "1000.00", categoryName: null, note: "Top-up",
    transfer: { transferId: "T1", mirrorRecordId: "x1", mirrorAccountId: "wa" } });
  const both = planSync({ accounts, records: [out, inn] }, [], mapping);
  check("mapped pair → one entry", both.create.length, 1);
  checkDeep("keyed by outgoing leg, counter = other Kosh account", [both.create[0].externalId, both.create[0].counter], ["wallet:x1", { via: "account", koshAccountId: KB }]);

  const toUnmapped = rec({ id: "y1", accountId: "wa", amount: "-300.00", transfer: { transferId: "T2", mirrorRecordId: "y2", mirrorAccountId: "wc" } });
  const mirror = rec({ id: "y2", accountId: "wc", amount: "300.00", transfer: { transferId: "T2", mirrorRecordId: "y1", mirrorAccountId: "wa" } });
  const half = planSync({ accounts, records: [toUnmapped, mirror] }, [], mapping);
  checkDeep("unmapped mirror → transit", half.create.map((entry) => entry.counter), [{ via: "transit" }]);
  check("unmapped leg skipped", half.skippedUnmapped, 1);

  // A transit leg posted earlier is superseded once the other account is mapped.
  const local = [{ externalId: "wallet:y2", transactionId: "old", signature: "s" }];
  const remapped = planSync({ accounts, records: [toUnmapped, mirror] }, local, new Map([...mapping, ["wc", "44444444-4444-4444-8444-444444444444"]]));
  check("superseded leg removed", remapped.remove.map((entry) => entry.transactionId).join(), "old");
  // Unmapping keeps what was imported.
  const unmapped = planSync({ accounts, records: [rec({ id: "r1" })] }, [{ externalId: "wallet:r1", transactionId: "k", signature: "s" }], new Map());
  check("unmapped account: imported entries kept", unmapped.remove.length, 0);
}

section("opening balance");
{
  const withInitial = [account("wa", "-8946.00"), account("wb")];
  const plan = planSync({ accounts: withInitial, records: [rec({ id: "r1", recordDate: "2026-03-05T06:00:00Z" })] }, [], mapping);
  const opening = plan.create.find((entry) => entry.counter.via === "opening");
  check("opening created once", opening?.externalId, "wallet-opening:wa");
  check("opening dated the day before the first record", opening?.date, "2026-03-04");
  check("opening amount", opening?.amount, "-8946.00");
  const posted = [{ externalId: "wallet-opening:wa", transactionId: "o", signature: opening!.signature }];
  const records = [rec({ id: "r1", recordDate: "2026-03-05T06:00:00Z" })];
  const localAll = [...posted, ...plan.create.filter((e) => e.counter.via !== "opening").map((e) => ({ externalId: e.externalId, transactionId: "t-" + e.externalId, signature: e.signature }))];
  const again = planSync({ accounts: withInitial, records }, localAll, mapping);
  check("unchanged initial: not re-imported", again.create.length, 0);
  check("unchanged initial: no replace, no remove", again.replace.length + again.remove.length, 0);
  check("unchanged initial: counted unchanged", again.unchanged, 2);
  const thrice = planSync({ accounts: withInitial, records }, localAll, mapping);
  checkDeep("re-run is idempotent", [thrice.create.length, thrice.replace.length, thrice.remove.length], [0, 0, 0]);
}

section("opening balance refresh (amendment 2026-12-25)");
{
  const records = [rec({ id: "r1", recordDate: "2026-03-05T06:00:00Z" })];
  const first = planSync({ accounts: [account("wa", "-488.00"), account("wb")], records }, [], mapping, { signature: walletFingerprint });
  const local = first.create.map((e) => ({ externalId: e.externalId, transactionId: "t-" + e.externalId, signature: e.signature }));
  const flipped = planSync({ accounts: [account("wa", "488.00"), account("wb")], records }, local, mapping, { signature: walletFingerprint });
  check("changed initial → exactly one replace", flipped.replace.length, 1);
  check("replace targets the old opening txn", flipped.replace[0].old.transactionId, "t-wallet-opening:wa");
  check("new opening amount", flipped.replace[0].next.amount, "488.00");
  check("new opening dated as before", flipped.replace[0].next.date, "2026-03-04");
  check("no create, no remove", flipped.create.length + flipped.remove.length, 0);
  const zeroed = planSync({ accounts: [account("wa", "0.00"), account("wb")], records }, local, mapping, { signature: walletFingerprint });
  check("initial → 0 removes the opening", zeroed.remove.map((e) => e.externalId).join(), "wallet-opening:wa");
  check("initial → 0: no replace/create", zeroed.replace.length + zeroed.create.length, 0);
  const unmapped = planSync({ accounts: [account("wa", "0.00"), account("wb")], records }, local, new Map([["wb", KB]]), { signature: walletFingerprint });
  check("unmapped account keeps its opening", unmapped.remove.length, 0);

  // Source level: the replace becomes a reversal (remove old) + a new staged row.
  const read = walletSource.read({ accounts: [account("wa", "488.00"), account("wb")], records, local: local.map((e) => ({ transactionId: e.transactionId, externalId: e.externalId, fingerprint: e.signature })), mapping, openingAccountId: OPEN });
  check("source: old opening removed once", read.run.remove.map((r) => r.transactionId).join(), "t-wallet-opening:wa");
  const rows = read.run.batches.flatMap((b) => b.statement.rows);
  check("source: one new opening row", rows.map((r) => `${r.externalId} ${r.direction}`).join(), "wallet-opening:wa CREDIT");
  check("source: replaced count", read.replaced, 1);

  // Held-removal rules still apply to an opening removal.
  const onlyOpening = [{ transactionId: "o", externalId: "wallet-opening:wa", fingerprint: "x" }, { transactionId: "r", externalId: "wallet:r1", fingerprint: "x" }];
  const held = walletSource.read({ accounts: [account("wa", "0.00"), account("wb")], records: [], local: onlyOpening, mapping, openingAccountId: OPEN });
  checkTrue("opening removal is held with the rest when Wallet looks empty", held.removalsHeld !== null && held.run.remove.length === 0);
  check("held count includes the opening", held.heldRemovalCount, 2);
}

section("identical twins get distinct occurrences");
{
  const plan = planSync({ accounts, records: [rec({ id: "c1" }), rec({ id: "c2" })] }, [], mapping);
  checkDeep("occurrences", plan.create.map((entry) => entry.occurrence), [0, 1]);
  checkTrue("distinct fingerprints", walletFingerprint(plan.create[0]) !== walletFingerprint(plan.create[1]));
}

section("Wallet source → normalised statement rows");
{
  check("registered beside the file readers", PULL_SOURCES.includes(pullSourceFor("wallet")), true);
  const out = rec({ id: "x1", accountId: "wa", amount: "-1000.00", transfer: { transferId: "T1", mirrorRecordId: "x2", mirrorAccountId: "wb" } });
  const read = walletSource.read({
    accounts: [account("wa", "100.00"), account("wb")],
    records: [rec({ id: "r1" }), out],
    local: [],
    mapping,
    openingAccountId: OPEN,
  });
  check("one batch (only account A has rows)", read.run.batches.length, 1);
  const rows = read.run.batches[0].statement.rows;
  check("rows = opening + expense + transfer", rows.length, 3);
  const expense = rows.find((row) => row.externalId === "wallet:r1")!;
  check("expense is a DEBIT of 20.00", `${expense.direction} ${expense.amount.toDecimalString()}`, "DEBIT 20.00");
  check("expense has no counterpart (keyword categoriser decides)", expense.counterpart ?? null, null);
  const transfer = rows.find((row) => row.externalId === "wallet:x1")!;
  check("transfer names the other Kosh account", transfer.counterpart?.accountId?.value, KB);
  const opening = rows.find((row) => row.externalId === "wallet-opening:wa")!;
  check("opening posts against equity", `${opening.direction} ${opening.counterpart?.accountId?.value}`, `CREDIT ${OPEN}`);
  check("mutable capability declared", `${read.run.capabilities.mutable} ${read.run.capabilities.externalIdPrefix}`, "true wallet");

  // Second run with the ledger's fingerprints: nothing to do. Edit → remove + re-post.
  const local = rows.map((row, i) => ({ transactionId: `t${i}`, externalId: row.externalId!, fingerprint: null as string | null }));
  const plan = planSync({ accounts: [account("wa", "100.00"), account("wb")], records: [rec({ id: "r1" }), out] }, [], mapping, { signature: walletFingerprint });
  const withPrints = local.map((entry) => ({ ...entry, fingerprint: plan.create.find((p) => p.externalId === entry.externalId)?.signature ?? null }));
  const again = walletSource.read({ accounts: [account("wa", "100.00"), account("wb")], records: [rec({ id: "r1" }), out], local: withPrints, mapping, openingAccountId: OPEN });
  check("resync: no batches", again.run.batches.length, 0);
  check("resync: no removals", again.run.remove.length, 0);
  const edited = walletSource.read({ accounts: [account("wa", "100.00"), account("wb")], records: [rec({ id: "r1", amount: "-21.00" }), out], local: withPrints, mapping, openingAccountId: OPEN });
  check("edit: old removed", edited.run.remove.map((entry) => entry.externalId).join(), "wallet:r1");
  check("edit: re-posted", edited.run.batches[0].statement.rows.map((row) => row.amount.toDecimalString()).join(), "21.00");
}

section("mass-removal guard (R1)");
{
  const local = ["r1", "r2", "r3", "r4"].map((id) => ({ externalId: `wallet:${id}`, transactionId: id, signature: "s" }));
  const empty = planSync({ accounts, records: [] }, local, mapping);
  check("empty answer → all four would be removed", empty.remove.length, 4);
  checkTrue("empty answer holds removals", holdRemovals(empty, local, 0 as never) !== null);
  const most = planSync({ accounts, records: [rec({ id: "r1" })] }, local, mapping);
  checkTrue(">50% drop holds removals", holdRemovals(most, local, 1 as never) !== null);
  const one = planSync({ accounts, records: [rec({ id: "r1" }), rec({ id: "r2" }), rec({ id: "r3" })] }, local, mapping);
  check("a single deletion proceeds", holdRemovals(one, local, 3 as never), null);
  const read = walletSource.read({ accounts, records: [], local: local.map((e) => ({ transactionId: e.transactionId, externalId: e.externalId, fingerprint: "x" })), mapping, openingAccountId: OPEN });
  check("source drops held removals", read.run.remove.length, 0);
  checkTrue("and says why", (read.removalsHeld ?? "").includes("Nothing was deleted"));
  check("held count reported", read.heldRemovalCount, local.length);
  const applied = walletSource.read({ accounts, records: [], local: local.map((e) => ({ transactionId: e.transactionId, externalId: e.externalId, fingerprint: "x" })), mapping, openingAccountId: OPEN, applyHeldRemovals: true });
  check("owner-confirmed apply removes them", applied.run.remove.length, local.length);
  check("no hold when applied", applied.removalsHeld, null);
  check("no held count when applied", applied.heldRemovalCount, 0);
}

section("grouped liability sources");
{
  const group = new Map([["wa", KA], ["wb", KA]]);
  const out = rec({ id: "group-out", accountId: "wa", amount: "-10.00", transfer: { transferId: "g", mirrorRecordId: "group-in", mirrorAccountId: "wb" } });
  const incoming = rec({ id: "group-in", accountId: "wb", amount: "10.00", transfer: { transferId: "g", mirrorRecordId: "group-out", mirrorAccountId: "wa" } });
  check("internal paired transfer creates no self posting", planSync({ accounts, records: [out, incoming] }, [], group).create.length, 0);
  const twins = [account("wa", "-10.00"), { ...account("wb", "-10.00"), name: account("wa").name }];
  const openings = planSync({ accounts: twins, records: [] }, [], group, { signature: walletFingerprint }).create;
  check("one opening per member", openings.length, 2);
  checkTrue("same-name openings have distinct fingerprints", openings[0].signature !== openings[1].signature);
  const before = planSync({ accounts, records: [out, incoming] }, [], new Map([["wa", KA]]), { signature: walletFingerprint });
  const local = before.create.map((e) => ({ transactionId: "old", externalId: e.externalId, fingerprint: e.signature }));
  const linked = walletSource.read({ accounts, records: [out, incoming], local, mapping, openingAccountId: OPEN });
  check("linking mirror replaces formerly parked outgoing", linked.replaced, 1);
}

section("liability opening sign (amendment 2026-12-25)");
{
  const accts = [account("wa", "1000.00"), account("wb", "488.00")];
  const recs = [rec({ id: "r1" }), rec({ id: "c1", accountId: "wb", amount: "-488.00" })];
  // Before the fix: every opening signed with the unmarked narration.
  const legacy = planSync({ accounts: accts, records: recs }, [], mapping, { signature: walletFingerprint });
  const local = legacy.create.map((e, i) => ({ transactionId: `t${i}`, externalId: e.externalId, fingerprint: e.signature }));
  const liabilityAccountIds = new Set([KB]);
  const fixed = walletSource.read({ accounts: accts, records: recs, local, mapping, openingAccountId: OPEN, liabilityAccountIds });
  check("only the liability opening is replaced", fixed.replaced, 1);
  check("asset opening and records unchanged", fixed.unchanged, 3);
  const row = fixed.run.batches.flatMap((b) => b.statement.rows)[0];
  check("replaced row is the card opening", row.externalId, "wallet-opening:wb");
  check("+488 stays a cash-flow CREDIT row (posting reverses it)", row.direction, "CREDIT");
  // After repair the stored fingerprint is the marked one → idempotent.
  const repaired = local.map((e) => (e.externalId === "wallet-opening:wb"
    ? { ...e, fingerprint: walletFingerprint({ externalId: row.externalId!, koshAccountId: KB, amount: "488.00", currencyCode: "INR", date: row.date.toISO(), narration: row.description, counter: { via: "opening" }, occurrence: row.occurrence, updatedAt: null }) }
    : e));
  const again = walletSource.read({ accounts: accts, records: recs, local: repaired, mapping, openingAccountId: OPEN, liabilityAccountIds });
  checkTrue("repeat read is a no-op", again.replaced === 0 && again.created === 0 && again.removed === 0);
  const noSet = walletSource.read({ accounts: accts, records: recs, local, mapping, openingAccountId: OPEN });
  check("without liability ids nothing churns", noSet.replaced, 0);
}

done();
