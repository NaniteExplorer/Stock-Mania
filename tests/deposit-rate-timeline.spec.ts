/**
 * Phase 2 step 2 — dated official rates (deposit-wallet-sync.md).
 *
 *   - RateTimeline: rateOn boundaries and the EPF provisional carry-forward.
 *   - Monthly accrual at dated rates: with one rate per FY the result is the old
 *     per-FY maths to the paisa (values captured from the code before the change);
 *     PPF 2017-18 equals the exact quarterly sum.
 *   - Precedence: FY override > official timeline > account rate; actual interest wins.
 *   - Migration 0042 applies (seed), refuses duplicate live dates, rolls back.
 *   - Official-rate use cases: list / add (validation) / remove (tombstone).
 */

import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "@/infra/db/schema";
import type { Database } from "@/infra/db/client";
import { FixedClock, UserId } from "@/core/kernel";
import { Money } from "@/core/money";
import { Rate } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { Account, AccountCode, AccountType } from "@/domain/accounts";
import { EmployeeProvidentFund, PublicProvidentFund } from "@/domain/deposits";
import { RateTimeline, officialTimelines, rateHistory, type DatedRate } from "@/domain/scheme-rate-history";
import { DrizzleDepositRepository } from "@/infra/repositories";
import { AddOfficialRate, ListOfficialRates, RemoveOfficialRate } from "@/app/lending.usecases";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const on = (v: string) => CalendarDate.parse(v);
const r = (v: string) => Money.fromRupees(v);
const pct = (v: string) => Rate.annual(v, "ACT_365F");
const acct = (code: string) => Account.open({ userId: UserId.from("user-rt"), code: AccountCode.parse(code), name: code, type: AccountType.ASSET, subtype: "RETIREMENT" });

/** The seed of migration 0042, PPF exact quarters (2018-04-01 7.6 skipped: same rate). */
const PPF_SEED: readonly [string, string][] = [
  ["2011-04-01", "8.0"], ["2011-12-01", "8.6"], ["2012-04-01", "8.8"], ["2013-04-01", "8.7"], ["2016-04-01", "8.1"],
  ["2016-10-01", "8.0"], ["2017-04-01", "7.9"], ["2017-07-01", "7.8"], ["2018-01-01", "7.6"], ["2018-10-01", "8.0"],
  ["2019-04-01", "8.0"], ["2019-07-01", "7.9"], ["2020-04-01", "7.1"],
];
const dated = (scheme: "PPF" | "EPF", rows: readonly [string, string][]): DatedRate[] =>
  rows.map(([date, percent]) => ({ scheme, effectiveFrom: on(date), rate: pct(percent) }));
const ppfTimeline = RateTimeline.from("PPF", dated("PPF", PPF_SEED));

section("RateTimeline — rateOn boundaries");
{
  check("before the first row: none", ppfTimeline.rateOn(on("2011-03-31")), undefined);
  check("on the first effective date", ppfTimeline.rateOn(on("2011-04-01"))?.percent.toFixed(2), "8.00");
  check("day before a change keeps the old rate", ppfTimeline.rateOn(on("2017-06-30"))?.percent.toFixed(2), "7.90");
  check("on the change date takes the new rate", ppfTimeline.rateOn(on("2017-07-01"))?.percent.toFixed(2), "7.80");
  check("PPF current quarter carries the last rate", ppfTimeline.rateOn(on("2026-12-22"))?.percent.toFixed(2), "7.10");
  check("PPF carry-forward is not provisional", ppfTimeline.rateInfoOn(on("2026-12-22"))?.provisional, false);
  check("effectiveFrom reported", ppfTimeline.rateInfoOn(on("2026-12-22"))?.effectiveFrom.toISO(), "2020-04-01");
  const shuffled = RateTimeline.from("PPF", [...dated("PPF", PPF_SEED)].reverse());
  check("row order does not matter", shuffled.rateOn(on("2018-02-01"))?.percent.toFixed(2), "7.60");
  const epf = RateTimeline.fromYearly("EPF");
  check("EPF declared year: not provisional", epf.rateInfoOn(on("2025-12-01"))?.provisional, false);
  const running = epf.rateInfoOn(on("2026-12-22"));
  check("EPF running undeclared year: last declared rate", running?.rate.percent.toFixed(2), "8.25");
  check("…flagged provisional", running?.provisional, true);
  check("other schemes' rows are ignored", RateTimeline.from("EPF", dated("PPF", PPF_SEED)).isEmpty, true);
  check("officialTimelines falls back to the code table when empty", officialTimelines([]).PPF.rateOn(on("2017-05-01"))?.percent.toFixed(3), "7.775");
}

section("Regression — one rate per FY gives the old maths to the paisa");
{
  // Captured from the pre-change code (per-FY ratesByFinancialYear, 2026-12-22).
  const flat = (from: number, to: number, percent: string) =>
    Array.from({ length: to - from + 1 }, (_, i) => ({ scheme: "PPF" as const, effectiveFrom: on(`${from + i}-04-01`), rate: pct(percent) }));
  const ppfTerms = {
    openedOn: on("2021-06-10"),
    contributions: [{ financialYear: "2022-23", amount: r("50000") }],
    dated: [
      { on: on("2021-06-10"), amount: r("12345.67") }, { on: on("2023-09-04"), amount: r("40000") },
      { on: on("2024-01-20"), amount: r("33333.33") }, { on: on("2025-07-05"), amount: r("99999.99") },
    ],
  };
  const viaTimeline = new PublicProvidentFund(acct("Assets:PPF"), {
    ...ppfTerms,
    ratesByFinancialYear: new Map(),
    officialRates: RateTimeline.from("PPF", flat(2021, 2025, "7.1")),
  });
  checkDeep(
    "PPF schedule FY22–FY26 (interest, closing)",
    viaTimeline.schedule().rows.slice(0, 5).map((row) => [row.on.toISO(), row.interest.toDecimalString(), row.closing.toDecimalString()]),
    [["2022-03-31", "657.41", "13003.08"], ["2023-03-31", "4473.22", "67476.30"], ["2024-03-31", "6841.93", "147651.56"], ["2025-03-31", "10483.26", "158134.82"], ["2026-03-31", "16552.57", "274687.38"]],
  );
  check("PPF running-year accrual 2025-12-22", viaTimeline.accruedInRunningYear(on("2025-12-22")).toDecimalString(), "11527.27");
  const viaOverrides = new PublicProvidentFund(acct("Assets:PPF"), {
    ...ppfTerms,
    ratesByFinancialYear: new Map(["2021-22", "2022-23", "2023-24", "2024-25", "2025-26"].map((fy) => [fy, pct("7.1")])),
  });
  check("PPF overrides-only (no timeline) unchanged: FY26 interest", viaOverrides.schedule().rows[4].interest.toDecimalString(), "16552.57");
  check("note keeps the single-rate form", viaTimeline.schedule().rows[0].note, "2021-22 at 7.10%");

  const epfRates: [string, string][] = [["2021-04-01", "8.1"], ["2022-04-01", "8.15"], ["2023-04-01", "8.25"], ["2024-04-01", "8.25"]];
  const epf = new EmployeeProvidentFund(acct("Assets:EPF"), {
    openedOn: on("2021-04-01"),
    ratesByFinancialYear: new Map(),
    officialRates: RateTimeline.from("EPF", dated("EPF", epfRates)),
    contributions: [
      { financialYear: "2021-22", employee: r("21600.33"), employer: r("6600.01"), voluntary: r("1000") },
      { financialYear: "2022-23", employee: r("24000"), employer: r("7333.77"), voluntary: r("0") },
      { financialYear: "2024-25", employee: r("30001.11"), employer: r("9167"), voluntary: r("5000.5") },
    ],
    openingBalances: [{ on: on("2021-04-01"), amount: r("100000.07") }],
  });
  checkDeep(
    "EPF schedule FY22–FY25 (interest, closing)",
    epf.schedule().rows.map((row) => [row.on.toISO(), row.interest.toDecimalString(), row.closing.toDecimalString()]),
    [["2022-03-31", "9381.18", "138581.59"], ["2023-03-31", "12677.66", "182593.02"], ["2024-03-31", "15063.92", "197656.94"], ["2025-03-31", "18280.47", "260106.02"]],
  );
}

section("PPF 2017-18 — exact quarterly sum");
{
  // ₹1L carried in on 1 Apr 2017, ₹1L more on 3 Jan 2018 (by the 5th: earns Jan–Mar).
  const terms = {
    openedOn: on("2017-04-01"),
    contributions: [],
    openingBalances: [{ on: on("2017-04-01"), amount: r("100000") }],
    dated: [{ on: on("2018-01-03"), amount: r("100000") }],
    ratesByFinancialYear: new Map<string, Rate>(),
    officialRates: ppfTimeline,
  };
  const fund = new PublicProvidentFund(acct("Assets:PPF"), terms);
  const fy18 = fund.schedule().rows[0];
  // (1L × (3×7.9 + 6×7.8) + 2L × 3×7.6) / 1200 = 9675.00 (the 7.775 average would give 9718.75).
  check("2017-18 interest = 3 months 7.9 + 6 at 7.8 + 3 at 7.6", fy18.interest.toDecimalString(), "9675.00");
  check("note lists the quarters", fy18.note, "2017-18 at 7.78% avg (7.90/7.80/7.60%)");
  check("rateFor (display) = rate on 1 April", fund.rateFor("2017-18")?.percent.toFixed(2), "7.90");
  check("ratesIn lists 12 months", fund.ratesIn("2017-18").map((rate) => rate?.percent.toFixed(1)).join(","), "7.9,7.9,7.9,7.8,7.8,7.8,7.8,7.8,7.8,7.6,7.6,7.6");
  // Running-year accrual mid-2017-18: Apr–Jun at 7.9, Jul–Nov at 7.8 on 1L = (3×7.9+5×7.8)×1L/1200.
  check("running-year accrual uses each month's rate", fund.accruedInRunningYear(on("2017-11-30")).toDecimalString(), "5225.00");

  section("Precedence — FY override > official > account rate");
  const overridden = new PublicProvidentFund(acct("Assets:PPF"), { ...terms, ratesByFinancialYear: new Map([["2017-18", pct("7.0")]]) });
  // 1.5M lowest-sum × 7.0 / 1200.
  check("an account FY override beats the official quarters", overridden.schedule().rows[0].interest.toDecimalString(), "8750.00");
  const early = new PublicProvidentFund(acct("Assets:PPF"), {
    openedOn: on("2010-04-01"), contributions: [], dated: [{ on: on("2010-04-01"), amount: r("100000") }],
    ratesByFinancialYear: new Map(), officialRates: ppfTimeline, rate: pct("6.0"),
  });
  check("before the timeline starts the account rate applies", early.schedule().rows[0].interest.toDecimalString(), "6000.00");
  check("once it starts the official rate wins over the account rate", early.schedule().rows[1].note, "2011-12 at 8.20% avg (8.00/8.60%)");

  section("Actual interest still replaces the estimate");
  const actual = new PublicProvidentFund(acct("Assets:PPF"), { ...terms, actualInterestByFinancialYear: new Map([["2017-18", r("9000")]]) });
  const row = actual.schedule().rows[0];
  check("credited = actual", row.interest.toDecimalString(), "9000.00");
  check("estimate = the quarterly computation", row.estimatedInterest?.toDecimalString(), "9675.00");
}

section("EPF — a mid-year official change accrues monthly");
{
  const epf = new EmployeeProvidentFund(acct("Assets:EPF"), {
    openedOn: on("2030-04-01"),
    contributions: [{ financialYear: "2030-31", employee: r("12000"), employer: r("0"), voluntary: r("0") }],
    openingBalances: [{ on: on("2030-04-01"), amount: r("120000") }],
    ratesByFinancialYear: new Map(),
    officialRates: RateTimeline.from("EPF", dated("EPF", [["2030-04-01", "8.0"], ["2030-10-01", "9.0"]])),
  });
  // Σ_m (12×120000 + 12000×(m+1)) × r_m / 14400:
  // Apr–Sep at 8: (6×1,440,000 + 12000×21)×8 = 71,136,000; Oct–Mar at 9: (6×1,440,000 + 12000×57)×9 = 83,916,000.
  // (71,136,000 + 83,916,000) / 14400 = 10767.50
  check("EPF interest at month rates, one rounding", epf.schedule().rows[0].interest.toDecimalString(), "10767.50");
  const uniform = new EmployeeProvidentFund(acct("Assets:EPF"), {
    openedOn: on("2030-04-01"),
    contributions: [{ financialYear: "2030-31", employee: r("12000"), employer: r("0"), voluntary: r("0") }],
    openingBalances: [{ on: on("2030-04-01"), amount: r("120000") }],
    ratesByFinancialYear: new Map([["2030-31", pct("8.0")]]),
    officialRates: RateTimeline.from("EPF", dated("EPF", [["2030-04-01", "8.0"], ["2030-10-01", "9.0"]])),
  });
  // Override applies all year: (120000 + 12000×13/24) × 8% = 10120.00.
  check("an FY override covers all twelve months", uniform.schedule().rows[0].interest.toDecimalString(), "10120.00");
}

section("rateHistory with the dated timeline (additive fields)");
{
  const years = rateHistory({ scheme: "PPF", openedOn: "2016-04-01", today: "2018-05-01", shared: new Map(), own: new Map(), fallback: null, timeline: ppfTimeline });
  const fy18 = years.find((y) => y.financialYear === "2017-18");
  check("2017-18 percent = month-weighted average", fy18?.percent, "7.775");
  checkDeep("2017-18 percents list the quarters", fy18?.percents, ["7.9", "7.8", "7.6"]);
  check("2018-19 (7.6 then 8.0)", years.find((y) => y.financialYear === "2018-19")?.percents?.join("/"), "7.6/8");
  check("2016-17 (8.1 then 8.0)", years.find((y) => y.financialYear === "2016-17")?.percents?.join("/"), "8.1/8");
  const single = rateHistory({ scheme: "PPF", openedOn: "2021-04-01", today: "2021-05-01", shared: new Map(), own: new Map(), fallback: null, timeline: ppfTimeline });
  check("single-rate year has no percents", `${single[0].percent}/${single[0].percents === undefined}`, "7.1/true");
  const epf = rateHistory({ scheme: "EPF", openedOn: "2025-04-01", today: "2026-12-22", shared: new Map(), own: new Map(), fallback: null });
  check("EPF 2025-26 declared", `${epf[0].percent}/${epf[0].source}/${epf[0].provisional ?? false}`, "8.25/OFFICIAL/false");
  check("EPF 2026-27 provisional", `${epf[1].percent}/${epf[1].source}/${epf[1].provisional}`, "8.25/OFFICIAL/true");
}

const DB_FILE = "./tmp/deposit-rate-timeline.db";

async function main() {
  for (const suffix of ["", "-shm", "-wal"]) {
    try { rmSync(DB_FILE + suffix); } catch { /* none */ }
  }
  const client = createClient({ url: "file:" + DB_FILE });
  const db = drizzle(client, { schema }) as unknown as Database;
  const dir = "./src/infra/db/migrations";
  const apply = async (file: string) => {
    for (const statement of readFileSync(file, "utf8").split("--> statement-breakpoint")) {
      const trimmed = statement.trim();
      if (trimmed) await client.execute(trimmed);
    }
  };
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) await apply(`${dir}/${file}`);

  section("Migration 0042 — seed, uniqueness, rollback");
  const count = async (scheme: string) => Number((await client.execute({ sql: "SELECT count(*) AS n FROM official_scheme_rates WHERE scheme_key = ? AND deleted_at IS NULL", args: [scheme] })).rows[0].n);
  check("PPF seed rows", await count("PPF"), 13);
  check("EPF seed rows", await count("EPF"), 15);
  const declared = await client.execute("SELECT declared_on, rate_scaled FROM official_scheme_rates WHERE scheme_key = 'EPF' AND effective_from = '2025-04-01'");
  check("EPF 2025-26 declared 2026-03-02", declared.rows[0].declared_on, "2026-03-02");
  check("rate_scaled uses scheme_rates scaling", declared.rows[0].rate_scaled, pct("8.25").toScaledNumber());
  check("other EPF rows have no declaration date", Number((await client.execute("SELECT count(*) AS n FROM official_scheme_rates WHERE scheme_key='EPF' AND declared_on IS NOT NULL")).rows[0].n), 1);
  let duplicate = "accepted";
  try {
    await client.execute("INSERT INTO official_scheme_rates (id, scheme_key, effective_from, rate_scaled) VALUES ('dup', 'PPF', '2020-04-01', 71000000000)");
  } catch (error) {
    duplicate = (error as Error).name;
  }
  check("a second live row for the same scheme+date is refused", duplicate, "LibsqlError");
  await client.execute("UPDATE official_scheme_rates SET deleted_at = 1 WHERE id = 'ppf-2020-04-01'");
  await client.execute("INSERT INTO official_scheme_rates (id, scheme_key, effective_from, rate_scaled) VALUES ('dup', 'PPF', '2020-04-01', 71000000000)");
  checkTrue("…but allowed once the old one is tombstoned", true);
  await client.execute("DELETE FROM official_scheme_rates WHERE id = 'dup'");
  await client.execute("UPDATE official_scheme_rates SET deleted_at = NULL WHERE id = 'ppf-2020-04-01'");

  const repo = new DrizzleDepositRepository(db);
  const loaded = officialTimelines(await repo.officialRates());
  check("repository → timeline: PPF 2018-02 = 7.6", loaded.PPF.rateOn(on("2018-02-15"))?.percent.toFixed(2), "7.60");
  check("repository → timeline: EPF 2026-27 provisional", loaded.EPF.rateInfoOn(on("2026-12-22"))?.provisional, true);

  section("Official-rate use cases");
  const userId = UserId.from("user-rt");
  const clock = new FixedClock(new Date("2026-12-22T10:00:00Z"));
  const list = new ListOfficialRates(repo);
  const add = new AddOfficialRate(repo, clock);
  const remove = new RemoveOfficialRate(repo);
  const listed = await list.execute({ userId });
  check("list returns every live row", listed.ok ? listed.value.length : -1, 28);
  checkDeep("list row shape", listed.ok ? listed.value.find((row) => row.id === "epf-2025-04-01") : null, {
    id: "epf-2025-04-01", scheme: "EPF", effectiveFrom: "2025-04-01", percent: "8.25", declaredOn: "2026-03-02", sourceNote: "EPFO CBT (8.25%) for FY 2025-26",
  });
  const refused = async (label: string, input: Partial<Parameters<AddOfficialRate["execute"]>[0]>) => {
    const result = await add.execute({ userId, scheme: "EPF", effectiveFrom: "2026-04-01", percent: "8.3", ...input });
    check(label, result.ok ? "accepted" : result.error.name, "ValidationError");
  };
  await refused("percent 0 refused", { percent: "0" });
  await refused("percent 20 refused", { percent: "20" });
  await refused("percent text refused", { percent: "abc" });
  await refused("negative refused", { percent: "-1" });
  await refused("bad date refused", { effectiveFrom: "2026-02-30" });
  await refused("not ISO refused", { effectiveFrom: "01/04/2026" });
  await refused("far future refused", { effectiveFrom: "2030-04-01" });
  await refused("future declaration refused", { declaredOn: "2027-01-01" });
  await refused("duplicate live date refused", { effectiveFrom: "2025-04-01" });
  await refused("unknown scheme refused", { scheme: "NPS" as never });
  const added = await add.execute({ userId, scheme: "EPF", effectiveFrom: "2026-04-01", percent: "8.3", declaredOn: "2026-12-01", sourceNote: " CBT " });
  checkTrue("a valid rate is added", added.ok);
  const after = officialTimelines(await repo.officialRates());
  check("new rate applies to its FY", after.EPF.rateOn(on("2026-12-22"))?.percent.toFixed(2), "8.30");
  check("…and 2026-27 is no longer provisional", after.EPF.rateInfoOn(on("2026-12-22"))?.provisional, false);
  const newRow = (await list.execute({ userId }));
  check("note trimmed", newRow.ok ? newRow.value.find((row) => row.effectiveFrom === "2026-04-01")?.sourceNote : null, "CBT");
  if (added.ok) {
    const removed = await remove.execute({ userId, id: added.value.id });
    checkTrue("remove tombstones it", removed.ok);
    const again = await remove.execute({ userId, id: added.value.id });
    check("removing twice: NotFound", again.ok ? "removed" : again.error.name, "NotFoundError");
    const tomb = await client.execute({ sql: "SELECT deleted_at FROM official_scheme_rates WHERE id = ?", args: [added.value.id] });
    checkTrue("row kept as a tombstone", tomb.rows[0].deleted_at !== null);
    const readd = await add.execute({ userId, scheme: "EPF", effectiveFrom: "2026-04-01", percent: "8.35" });
    checkTrue("same date can be re-added after removal", readd.ok);
  }
  const anon = await list.execute({ userId: UserId.from("x") });
  checkTrue("an authenticated user may list", anon.ok);

  await client.execute("UPDATE official_scheme_rates SET deleted_at = 1");
  const fallback = officialTimelines(await repo.officialRates());
  check("all tombstoned → falls back to the code table", fallback.PPF.rateOn(on("2017-05-01"))?.percent.toFixed(3), "7.775");

  // Rollback files are plain scripts (no breakpoints), run as a whole like the runbook does.
  await client.executeMultiple(readFileSync("./src/infra/db/migrations/rollback/0042_official_scheme_rates.down.sql", "utf8"));
  const gone = await client.execute("SELECT count(*) AS n FROM sqlite_master WHERE name = 'official_scheme_rates'");
  check("rollback drops the table", Number(gone.rows[0].n), 0);
  await apply(`${dir}/0042_official_scheme_rates.sql`);
  check("0042 re-applies after rollback", await count("PPF"), 13);
  client.close();
}

main().then(done, (error) => {
  console.error(error);
  process.exit(1);
});
