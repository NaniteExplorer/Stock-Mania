/** TransitTransferMatcher (earned-income-and-wallet-reclassification.md, amendment 2026-12-29). Pure. */
import { TransitTransferMatcher, type TransitLeg } from "@/domain/transit-transfer-matcher";
import { check, done, section } from "./harness";

const leg = (transactionId: string, date: string, rupees: number, dir: "DEBIT" | "CREDIT", account: string): TransitLeg =>
  ({ transactionId, date, amountMinor: BigInt(rupees * 100), transitDirection: dir, counterpartAccountId: account });
const matcher = new TransitTransferMatcher();

section("pairing");
{
  const r = matcher.match([leg("a", "2026-04-01", 5000, "DEBIT", "axis"), leg("b", "2026-04-03", 5000, "CREDIT", "ppf")]);
  check("one pair", r.pairs.length, 1);
  check("outgoing is the debit leg", r.pairs[0].outgoing.transactionId, "a");
  check("gap", r.pairs[0].gapDays, 2);
  check("nothing unmatched", r.unmatched.length, 0);
}
{
  const r = matcher.match([leg("a", "2026-04-01", 5000, "DEBIT", "axis"), leg("b", "2026-04-01", 5000, "CREDIT", "axis")]);
  check("same account never pairs", r.pairs.length, 0);
  const s = matcher.match([leg("a", "2026-04-01", 5000, "DEBIT", "axis"), leg("b", "2026-04-01", 5000.01, "CREDIT", "ppf")]);
  check("different amount never pairs", s.pairs.length, 0);
  const t = matcher.match([leg("a", "2026-04-01", 5000, "DEBIT", "axis"), leg("b", "2026-04-01", 5000, "DEBIT", "ppf")]);
  check("same direction never pairs", t.pairs.length, 0);
}

section("gap limit");
check("5 days pairs", matcher.match([leg("a", "2026-04-01", 10, "DEBIT", "x"), leg("b", "2026-04-06", 10, "CREDIT", "y")]).pairs.length, 1);
check("6 days does not", matcher.match([leg("a", "2026-04-01", 10, "DEBIT", "x"), leg("b", "2026-04-07", 10, "CREDIT", "y")]).pairs.length, 0);
check("across month end", matcher.match([leg("a", "2026-03-30", 10, "DEBIT", "x"), leg("b", "2026-04-02", 10, "CREDIT", "y")]).pairs[0]?.gapDays, 3);

section("closest wins, deterministic tie-break");
{
  const legs = [leg("out", "2026-04-05", 100, "DEBIT", "axis"), leg("far", "2026-04-01", 100, "CREDIT", "ppf"), leg("near", "2026-04-06", 100, "CREDIT", "nps")];
  const r = matcher.match(legs);
  check("closest incoming chosen", r.pairs[0].incoming.transactionId, "near");
  check("other left unmatched", r.unmatched.map((l) => l.transactionId).join(), "far");
  const reversed = matcher.match([...legs].reverse());
  check("input order irrelevant", reversed.pairs[0].incoming.transactionId, "near");
}
{
  const legs = [leg("o2", "2026-04-02", 100, "DEBIT", "axis"), leg("o1", "2026-04-02", 100, "DEBIT", "sbi"), leg("i1", "2026-04-02", 100, "CREDIT", "ppf")];
  check("equal gap: lower id wins", matcher.match(legs).pairs[0].outgoing.transactionId, "o1");
  check("same for shuffled input", matcher.match([legs[2], legs[0], legs[1]]).pairs[0].outgoing.transactionId, "o1");
}

section("duplicate of existing");
{
  const lone = leg("t", "2026-05-10", 2500, "CREDIT", "card"); // transit paid the card ⇒ card DEBIT
  const r = matcher.match([lone], [
    { transactionId: "wrong-dir", accountId: "card", direction: "CREDIT", amountMinor: BigInt(250000), date: "2026-05-10" },
    { transactionId: "far", accountId: "card", direction: "DEBIT", amountMinor: BigInt(250000), date: "2026-05-20" },
    { transactionId: "bank-pay", accountId: "card", direction: "DEBIT", amountMinor: BigInt(250000), date: "2026-05-12" },
  ]);
  check("duplicate found", r.duplicates.map((d) => d.existingTransactionId).join(), "bank-pay");
  check("not unmatched", r.unmatched.length, 0);
  const two = matcher.match([lone, leg("t2", "2026-05-11", 2500, "CREDIT", "card")], [
    { transactionId: "bank-pay", accountId: "card", direction: "DEBIT", amountMinor: BigInt(250000), date: "2026-05-12" },
  ]);
  check("an existing posting is claimed once", two.duplicates.length, 1);
  check("the other stays unmatched", two.unmatched.length, 1);
  const paired = matcher.match([leg("o", "2026-05-10", 2500, "DEBIT", "axis"), lone], [
    { transactionId: "bank-pay", accountId: "card", direction: "DEBIT", amountMinor: BigInt(250000), date: "2026-05-12" },
  ]);
  check("pairing comes before duplicates", `${paired.pairs.length}/${paired.duplicates.length}`, "1/0");
}

done();
