import { CalendarDate } from "@/core/time";
import { Ratio } from "@/core/units";
import { celestialRank, daysAtUpper, RANKS, rating, worthGrowth, yearsMonths } from "@/domain/scoring/celestial-rank";
import { tierFor, type CeilingFacts } from "@/domain/scoring/tiers";
import type { TierRecord } from "@/domain/scoring/tier-history";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const fine: CeilingFacts = { healthCover: "covered", foir: Ratio(0.3) };
const noCover: CeilingFacts = { healthCover: "declared-absent", foir: Ratio(0.3) };
const rank = (s: number, days = 0, facts = fine, prev: "LOWER" | "MIDDLE" | "UPPER" | null = null) =>
  celestialRank({ score: Ratio(s), tier: tierFor(Ratio(s), facts, prev), daysAtUpper: days, provisional: false });
const d = (iso: string) => CalendarDate.parse(iso);

section("ladder");
check("nine ranks", RANKS.length, 9);
checkDeep("band floors match the tier floors", [RANKS[0].floor, RANKS[3].floor, RANKS[6].floor], [0, 0.4, 0.8]);
checkTrue("floors strictly rise", RANKS.every((r, i) => i === 0 || r.floor > RANKS[i - 1].floor));
check("rating is composite × 2100", rating(Ratio(0.845)), 1775);

section("rank inside a band");
check("0.10 is Spark", rank(0.1).rank.id, "SPARK");
check("0.30 is Comet", rank(0.3).rank.id, "COMET");
check("0.55 is Pulsar", rank(0.55).rank.id, "PULSAR");
check("0.70 is Quasar", rank(0.7).rank.id, "QUASAR");
check("band name", rank(0.55).bandName, "Radiant");
check("points to next rank", rank(0.55).pointsToNext, Math.round(RANKS[5].floor * 2100) - rating(Ratio(0.55)));

check("rank and points agree at a rounded floor", [rank(0.53329).rank.id, rank(0.53329).pointsToNext].join(","), "PULSAR,280");

section("Celestial record");
check("0.95 with no record shows Quasar", rank(0.95, 0).rank.id, "QUASAR");
checkTrue("and says the record held it", rank(0.95, 0).heldByRecord);
check("next is Nebula, 0 points, record needed", [rank(0.95, 0).next?.id, rank(0.95, 0).pointsToNext, rank(0.95, 0).recordNeededDays].join(","), "NEBULA,0,730");
check("0.95 with 2 years is Nebula", rank(0.95, 730).rank.id, "NEBULA");
check("0.95 with 3 years is Zenith", rank(0.95, 1095).rank.id, "ZENITH");
check("0.95 with 5 years is Singularity", rank(0.95, 1825).rank.id, "SINGULARITY");
check("0.85 with 5 years is Nebula (score decides within the record)", rank(0.85, 1825).rank.id, "NEBULA");
check("top has no next", rank(0.95, 1825).next, null);

section("ceilings and margin");
check("no health cover caps at Quasar", rank(0.95, 2000, noCover).rank.id, "QUASAR");
checkTrue("and names the ceiling as the blocker", (rank(0.95, 2000, noCover).blocked ?? "").includes("health cover"));
check("blocked has no points", rank(0.95, 2000, noCover).pointsToNext, null);
check("held by margin at 0.78 stays in Celestial band at its lowest met rank", rank(0.78, 800, fine, "UPPER").rank.id, "NEBULA");

section("record from history");
const hist: TierRecord[] = [
  { on: d("2026-01-01"), tier: "MIDDLE", earned: "MIDDLE", score: Ratio(0.7) },
  { on: d("2026-02-01"), tier: "UPPER", earned: "UPPER", score: Ratio(0.85) },
  { on: d("2026-03-01"), tier: "MIDDLE", earned: "MIDDLE", score: Ratio(0.75) },
  { on: d("2026-04-01"), tier: "UPPER", earned: "UPPER", score: Ratio(0.82) },
];
check("cumulative, a drop does not reset", daysAtUpper(hist, d("2026-04-11")), 28 + 10);
check("empty history", daysAtUpper([], d("2026-04-11")), 0);
check("years and months", yearsMonths(1430), "3 yr 10 mo");

section("growth");
const g = worthGrowth(118, 100, d("2025-12-27"));
checkTrue("18% growth", g.state === "measured" && Math.abs(g.pct - 18) < 1e-9);
check("no past worth refuses", worthGrowth(100, null, d("2025-12-27")).state, "refused");
check("negative worth refuses", worthGrowth(100, -5, d("2025-12-27")).state, "refused");

done();
