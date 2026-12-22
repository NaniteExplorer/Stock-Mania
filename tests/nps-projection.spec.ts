/**
 * NPS choice, allocation and corpus estimate (nps-projection.md steps 1–4).
 * Pure domain math, then the store + use cases on a real migrated libSQL file.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import { users } from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { AccountId } from "@/domain/accounts";
import { GLIDE_PATHS, glideAllocationAt } from "@/domain/nps-glide-paths";
import {
  allocationAt,
  classBpsFromJson,
  classBpsToJson,
  monthlyEquivalent,
  npsExitSplit,
  projectNps,
  roundToNearestThousand,
  scenarioReturns,
  validateActiveAllocation,
  validateNpsPlan,
  estimatedNpsValue,
  type NpsPlan,
} from "@/domain/nps-projection";
import { GetNpsProjections, SetNpsPlan, monthlySipOn, type NpsPositionSource } from "@/app/nps-projection.usecases";
import { DrizzleNpsPlanStore } from "@/infra/nps-plan-store";
import { DrizzleOwnerProfileStore } from "@/infra/projection-store";
import { check, checkDeep, done, section } from "./harness";

const d = CalendarDate.parse;
const r = (rupees: string) => Money.fromRupees(rupees);

section("estimatedNpsValue: assumed-return estimate while units are pending");
{
  const d = (iso: string) => CalendarDate.parse(iso);
  check("nothing paid in: no estimate", estimatedNpsValue([], d("2026-12-22")), null);
  check("paid today: worth what was paid", estimatedNpsValue([{ on: d("2026-12-22"), amount: r("1000") }], d("2026-12-22"))?.toDecimalString(), "1000.00");
  check("one year at 9%", estimatedNpsValue([{ on: d("2025-12-22"), amount: r("10000") }], d("2026-12-22"))?.toDecimalString(), "10900.00");
  check("a payment after asOf is ignored", estimatedNpsValue([{ on: d("2026-12-22"), amount: r("1000") }, { on: d("2027-01-05"), amount: r("5000") }], d("2026-12-22"))?.toDecimalString(), "1000.00");
  check("custom return", estimatedNpsValue([{ on: d("2025-12-22"), amount: r("10000") }], d("2026-12-22"), 1000)?.toDecimalString(), "11000.00");
}
const DB_FILE = "./tmp/nps-projection.db";

const active: NpsPlan = { choice: "ACTIVE", allocation: { E: 5000, C: 3000, G: 2000, A: 0 }, returns: { E: 1200, C: 1200, G: 1200, A: 1200 }, targetDate: null, subscriber: "NON_GOVT" };

async function main() {
  section("Active allocation validation");
  checkDeep("valid 50/30/20/0", validateActiveAllocation({ E: 5000, C: 3000, G: 2000, A: 0 }), {});
  check("sum ≠ 100 refused", Object.keys(validateActiveAllocation({ E: 5000, C: 3000, G: 1000, A: 0 })).includes("allocation"), true);
  check("E 80% refused in Tier I", Object.keys(validateActiveAllocation({ E: 8000, C: 1000, G: 1000, A: 0 })).includes("allocation.E"), true);
  checkDeep("E 100% allowed in Tier II", validateActiveAllocation({ E: 10000, C: 0, G: 0, A: 0 }, "TIER_II"), {});
  check("A 6% refused", Object.keys(validateActiveAllocation({ E: 5000, C: 3000, G: 1400, A: 600 })).includes("allocation.A"), true);
  check("fractional bps refused", Object.keys(validateActiveAllocation({ E: 5000.5, C: 3000, G: 1999.5, A: 0 })).length > 0, true);
  check("missing allocation refused", Object.keys(validateActiveAllocation(null)).length, 1);
  check("Auto with an allocation refused", Object.keys(validateNpsPlan({ ...active, choice: "AUTO_LC50" })).includes("allocation"), true);
  check("returns above 30% refused", Object.keys(validateNpsPlan({ ...active, returns: { E: 3100, C: 0, G: 0, A: 0 } })).includes("returns.E"), true);
  checkDeep("codec round-trip", classBpsFromJson(classBpsToJson({ E: 1, C: 2, G: 3, A: 4 })), { E: 1, C: 2, G: 3, A: 4 });
  check("bad JSON reads null", classBpsFromJson("{oops"), null);

  section("glide paths (PFRDA/2025/16, verified)");
  check("tables marked verified", Object.values(GLIDE_PATHS).every((t) => t.verified), true);
  check("PIB check age 47: LC75 E 29%", glideAllocationAt(GLIDE_PATHS.AUTO_LC75, 47).E, 2900);
  check("PIB check age 47: LC50 E 26%", glideAllocationAt(GLIDE_PATHS.AUTO_LC50, 47).E, 2600);
  check("PIB check age 47: BLC E 46%", glideAllocationAt(GLIDE_PATHS.BLC, 47).E, 4600);
  check("PIB check age 47: LC25 E 13%", glideAllocationAt(GLIDE_PATHS.AUTO_LC25, 47).E, 1300);
  checkDeep("LC75 at 30 uses the 35 row", glideAllocationAt(GLIDE_PATHS.AUTO_LC75, 30), { E: 7500, C: 1000, G: 1500, A: 0 });
  checkDeep("LC75 at 42", glideAllocationAt(GLIDE_PATHS.AUTO_LC75, 42), { E: 4700, C: 1700, G: 3600, A: 0 });
  checkDeep("LC75 at 52", glideAllocationAt(GLIDE_PATHS.AUTO_LC75, 52), { E: 1800, C: 1600, G: 6600, A: 0 });
  checkDeep("LC75 at 58 holds the 55 row", glideAllocationAt(GLIDE_PATHS.AUTO_LC75, 58), { E: 1500, C: 1000, G: 7500, A: 0 });
  checkDeep("LC25 at 40 (n=5)", glideAllocationAt(GLIDE_PATHS.AUTO_LC25, 40), { E: 2000, C: 3500, G: 4500, A: 0 });
  checkDeep("BLC at 45 boundary", glideAllocationAt(GLIDE_PATHS.BLC, 45), { E: 5000, C: 3000, G: 2000, A: 0 });
  check("BLC at 46 G 24%", glideAllocationAt(GLIDE_PATHS.BLC, 46).G, 2400);
  checkDeep("BLC at 55", glideAllocationAt(GLIDE_PATHS.BLC, 55), { E: 3500, C: 1000, G: 5500, A: 0 });
  let allSum = true;
  for (const t of Object.values(GLIDE_PATHS)) for (let age = 18; age <= 70; age++) { const a = glideAllocationAt(t, age); if (a.E + a.C + a.G !== 10000) allSum = false; }
  check("every age sums to 100%", allSum, true);
  checkDeep("Active ignores age", allocationAt(active, 50), active.allocation);

  section("projection math (hand-computed)");
  const dob = d("1990-01-01");
  const oneYearTierII: NpsPlan = { ...active, targetDate: d("2027-01-01") };
  const sipOnly = projectNps({ tier: "TIER_II", currentValue: Money.zero(), monthlySip: r("1000"), bornOn: dob, asOf: d("2026-01-01"), plan: oneYearTierII });
  check("status ok, kind ESTIMATE", sipOnly.status === "ok" && sipOnly.kind, "ESTIMATE");
  if (sipOnly.status === "ok") {
    check("12 months", sipOnly.months, 12);
    // 1000 × ((1.01^12 − 1) / 0.01) = 12682.503… → ₹12,682.50
    check("₹1,000 SIP at 12% for a year = ₹12,682.50", sipOnly.scenarios.expected.corpus.minor, 1268250n);
    check("low (10%) = ₹12,565.57", sipOnly.scenarios.low.corpus.minor, 1256557n);
    check("high (14%) = ₹12,800.75", sipOnly.scenarios.high.corpus.minor, 1280075n);
    check("one yearly point", sipOnly.scenarios.expected.yearly.length, 1);
    check("Tier II has no exit split", sipOnly.scenarios.expected.exit, null);
    check("Active has no glide meta", sipOnly.glide, null);
  }
  const lump = projectNps({ tier: "TIER_II", currentValue: r("100000"), monthlySip: Money.zero(), bornOn: dob, asOf: d("2026-01-01"), plan: oneYearTierII });
  check("zero SIP: ₹1 lakh × 1.01^12 = ₹1,12,682.50", lump.status === "ok" ? lump.scenarios.expected.corpus.minor : -1n, 11268250n);
  checkDeep("scenarios ±2pp, floor 0", scenarioReturns({ E: 1000, C: 100, G: 750, A: 0 }).low, { E: 800, C: 0, G: 550, A: 0 });
  const tierI = projectNps({ tier: "TIER_I", currentValue: r("500000"), monthlySip: r("5000"), bornOn: d("1986-06-15"), asOf: d("2026-12-22"), plan: { ...active, choice: "AUTO_LC50", allocation: null, returns: null } });
  if (tierI.status === "ok") {
    check("Tier I horizon = 60th birthday", tierI.horizon.toString(), "2046-06-15");
    check("series ends at the last whole month before the horizon", tierI.scenarios.expected.yearly.at(-1)?.on.toString(), "2046-05-22");
    check("low < expected < high", tierI.scenarios.low.corpus.isLessThan(tierI.scenarios.expected.corpus) && tierI.scenarios.expected.corpus.isLessThan(tierI.scenarios.high.corpus), true);
    check("Tier I carries an exit split", tierI.scenarios.expected.exit !== null, true);
    check("glide meta verified", tierI.glide?.verified, true);
    const again = projectNps({ tier: "TIER_I", currentValue: r("500000"), monthlySip: r("5000"), bornOn: d("1986-06-15"), asOf: d("2026-12-22"), plan: { ...active, choice: "AUTO_LC50", allocation: null, returns: null } });
    check("deterministic", again.status === "ok" && again.scenarios.expected.corpus.equals(tierI.scenarios.expected.corpus), true);
  } else check("Tier I projected", tierI.status, "ok");
  checkDeep("missing DOB → needs-dob, no throw", projectNps({ tier: "TIER_I", currentValue: r("1"), monthlySip: Money.zero(), bornOn: null, asOf: d("2026-12-22"), plan: active }), { status: "needs-dob" });
  check("past horizon", projectNps({ tier: "TIER_I", currentValue: r("1"), monthlySip: Money.zero(), bornOn: d("1960-01-01"), asOf: d("2026-12-22"), plan: active }).status, "past-horizon");

  section("exit split (PFRDA press release 19 Dec 2025)");
  const e1 = npsExitSplit(r("800000"), "NON_GOVT");
  check("≤ ₹8L: all lump sum", e1.lumpSum.minor === r("800000").minor && e1.annuity.isZero, true);
  const e2 = npsExitSplit(r("1000000"), "NON_GOVT");
  check("₹10L: ₹6L lump", e2.lumpSum.minor, r("600000").minor);
  check("₹10L: ₹4L annuity", e2.annuity.minor, r("400000").minor);
  const e3 = npsExitSplit(r("5000000"), "NON_GOVT");
  check("₹50L non-govt: 80% lump", e3.lumpSum.minor, r("4000000").minor);
  check("rule tag", e3.rule, "PERCENT_80_20");
  const g1 = npsExitSplit(r("5000000"), "GOVT");
  check("₹50L govt: 60% lump", g1.lumpSum.minor, r("3000000").minor);
  check("₹50L govt: 40% annuity", g1.annuity.minor, r("2000000").minor);
  check("govt ≤ ₹8L also full lump", npsExitSplit(r("700000"), "GOVT").rule, "FULL_LUMP_SUM");
  check("govt ₹10L: ₹6L slab", npsExitSplit(r("1000000"), "GOVT").rule, "FIXED_6_LAKH");
  check("verified flag", e3.verified, true);

  section("display and SIP helpers");
  check("₹12,682.50 → ₹13,000", roundToNearestThousand(r("12682.50")).minor, r("13000").minor);
  check("₹12,499.99 → ₹12,000", roundToNearestThousand(r("12499.99")).minor, r("12000").minor);
  check("quarterly ₹3,000 → ₹1,000/month", monthlyEquivalent(r("3000"), "QUARTERLY").minor, r("1000").minor);
  const seg = { startOn: d("2025-01-01"), day: 5, amount: r("2000"), employee: Money.zero(), employer: Money.zero(), voluntary: Money.zero(), fromAccountId: null, npsScheme: null, endOn: null, mode: "AUTO" as const, frequency: "MONTHLY" as const };
  check("live SIP segment", monthlySipOn({ segments: [seg] }, d("2026-12-22"), Money.zero().currency).minor, r("2000").minor);
  check("ended SIP → zero", monthlySipOn({ segments: [{ ...seg, endOn: d("2026-01-01") }] }, d("2026-12-22"), Money.zero().currency).isZero, true);
  check("no SIP → zero", monthlySipOn(null, d("2026-12-22"), Money.zero().currency).isZero, true);

  section("store + use cases, owner-scoped (real DB, all migrations)");
  for (const suffix of ["", "-shm", "-wal"]) { try { rmSync(DB_FILE + suffix); } catch { /* none */ } }
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  const dir = "./src/infra/db/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(`${dir}/${file}`, "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await client.execute(statement.trim());
    }
  }
  await client.execute("PRAGMA foreign_keys = OFF");
  const now = new Date("2026-12-22T06:00:00Z");
  const owner = UserId.from("user_nps_1");
  const other = UserId.from("user_nps_2");
  for (const id of [owner, other]) await db.insert(users).values({ id: id.value, name: "T", email: `${id.value}@example.com`, emailVerified: true, createdAt: now, updatedAt: now });
  await client.execute("INSERT INTO deposit_terms (id, user_id, account_id, kind, currency, opened_on, nps_tier) VALUES ('t1','user_nps_1','11111111-1111-4111-8111-111111111111','NPS','INR','2020-01-01','TIER_I'), ('t2','user_nps_1','22222222-2222-4222-8222-222222222222','NPS','INR','2020-01-01','TIER_II'), ('f1','user_nps_1','44444444-4444-4444-8444-444444444444','FD','INR','2020-01-01',NULL)");
  const store = new DrizzleNpsPlanStore(db);
  const setPlan = new SetNpsPlan(store);
  check("no plans before 0043 data", (await store.loadPlans(owner)).size, 0);
  check("save Active on Tier I", (await setPlan.execute({ userId: owner, accountId: AccountId.from("11111111-1111-4111-8111-111111111111"), plan: active })).ok, true);
  checkDeep("reads back", (await store.loadPlans(owner)).get("11111111-1111-4111-8111-111111111111"), active);
  check("Tier I target date refused", (await setPlan.execute({ userId: owner, accountId: AccountId.from("11111111-1111-4111-8111-111111111111"), plan: { ...active, targetDate: d("2040-01-01") } })).ok, false);
  check("Tier II target + E 100% ok", (await setPlan.execute({ userId: owner, accountId: AccountId.from("22222222-2222-4222-8222-222222222222"), plan: { ...active, allocation: { E: 10000, C: 0, G: 0, A: 0 }, targetDate: d("2040-01-01"), subscriber: "GOVT" } })).ok, true);
  check("invalid allocation refused", (await setPlan.execute({ userId: owner, accountId: AccountId.from("11111111-1111-4111-8111-111111111111"), plan: { ...active, allocation: { E: 9000, C: 1000, G: 0, A: 0 } } })).ok, false);
  const foreign = await setPlan.execute({ userId: other, accountId: AccountId.from("11111111-1111-4111-8111-111111111111"), plan: active });
  check("other user's account: not found", !foreign.ok && foreign.error.constructor.name, "NotFoundError");
  check("other user sees no plans", (await store.loadPlans(other)).size, 0);
  check("FD account is not NPS", (await setPlan.execute({ userId: owner, accountId: AccountId.from("44444444-4444-4444-8444-444444444444"), plan: active })).ok, false);
  check("clear", (await setPlan.execute({ userId: owner, accountId: AccountId.from("11111111-1111-4111-8111-111111111111"), plan: null })).ok, true);
  check("cleared reads absent", (await store.loadPlans(owner)).has("11111111-1111-4111-8111-111111111111"), false);
  await setPlan.execute({ userId: owner, accountId: AccountId.from("11111111-1111-4111-8111-111111111111"), plan: { ...active, choice: "AUTO_LC75", allocation: null, returns: null } });

  const profiles = new DrizzleOwnerProfileStore(db);
  const positions: NpsPositionSource = {
    async npsPositions(userId) {
      if (!userId.equals(owner)) return [];
      return [
        { accountId: "11111111-1111-4111-8111-111111111111", name: "NPS Tier I", tier: "TIER_I", currentValue: r("300000"), sip: null },
        { accountId: "22222222-2222-4222-8222-222222222222", name: "NPS Tier II", tier: "TIER_II", currentValue: r("50000"), sip: null },
        { accountId: "33333333-3333-4333-8333-333333333333", name: "NPS new", tier: "TIER_I", currentValue: r("0"), sip: null },
      ];
    },
  };
  const get = new GetNpsProjections(positions, store, profiles);
  const noDob = await get.execute({ userId: owner, asOf: d("2026-12-22") });
  check("without DOB: needs-dob", noDob.ok && noDob.value.items[0].projection.status, "needs-dob");
  check("account with no plan: no-plan", noDob.ok && noDob.value.items[2].projection.status, "no-plan");
  await profiles.setBornOn(owner, d("1990-04-15"));
  const withDob = await get.execute({ userId: owner, asOf: d("2026-12-22") });
  check("with DOB: ok", withDob.ok && withDob.value.items[0].projection.status, "ok");
  const t2 = withDob.ok ? withDob.value.items[1].projection : null;
  check("Tier II horizon = target date", t2?.status === "ok" ? t2.horizon.toString() : "", "2040-01-01");
  check("returns default when none stored", withDob.ok && withDob.value.items[0].plan?.returns, null);
  const otherView = await get.execute({ userId: other, asOf: d("2026-12-22") });
  check("other user gets nothing", otherView.ok && otherView.value.items.length, 0);

  client.close();
  done();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
