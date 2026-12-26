/**
 * Point-in-time catalog editions (access-tier-history.md step 1, D2).
 */
import { CalendarDate } from "@/core/time";
import { catalogResolver } from "@/domain/card-catalog-editions";
import { CATALOG_EDITIONS, catalogAt } from "@/infra/card-catalog/editions";
import catalog from "@/infra/card-catalog/catalog.json";
import { check, checkTrue, done, section, throws } from "./harness";

const on = CalendarDate.parse;

section("two-edition fixture: point-in-time lookup");
const fixture = catalogResolver([
  { edition: "2027-06-01", cards: { regalia: { name: "Regalia", tier: "mid", annualFeeInr: 2500, status: "discontinued" } } },
  { edition: "2026-12-14", cards: { regalia: { name: "Regalia", tier: "premium", annualFeeInr: 2500, status: "active" } } },
]);
check("before the first edition → earliest edition", fixture(on("2020-01-01")).version, "2026-12-14");
checkTrue("before the first edition is marked assumed", fixture(on("2020-01-01")).assumed);
check("on the first edition's day", fixture(on("2026-12-14")).version, "2026-12-14");
checkTrue("on the first edition's day is not assumed", !fixture(on("2026-12-14")).assumed);
check("between editions → the older one", fixture(on("2027-05-31")).product("regalia")?.tier, "premium");
check("on the second edition's day → the newer one", fixture(on("2027-06-01")).product("regalia")?.tier, "mid");
check("unknown product → null", fixture(on("2027-06-01")).product("nope"), null);
check("edition starts are sorted", fixture.starts.map(String).join(","), "2026-12-14,2027-06-01");
check("latest edition id", fixture.latest, "2027-06-01");
throws("no editions refused", () => catalogResolver([]), "At least one");
throws("duplicate edition refused", () => catalogResolver([{ edition: "2026-12-14", cards: {} }, { edition: "2026-12-14", cards: {} }]), "Duplicate");

section("shipped editions");
check("first shipped edition", CATALOG_EDITIONS[0].edition, "2026-12-14");
check("catalogAt today → latest shipped", catalogAt(on("2026-12-25")).version, catalogAt.latest);
const latest = CATALOG_EDITIONS.find((e) => e.edition === catalogAt.latest)!;
const live = (catalog as unknown as { cards: { id: string; name: string; tier: string | null; status: string; fees: { annualInr: number | null } | null }[] }).cards;
const drift = live.filter((card) => {
  const e = latest.cards[card.id];
  return !e || e.tier !== card.tier || e.name !== card.name || e.annualFeeInr !== (card.fees?.annualInr ?? null) || e.status !== card.status;
});
check("latest edition matches catalog.json (cut a new edition after a re-import)", drift.map((c) => c.id).join(",") || "none", "none");
check("latest edition has no cards missing from catalog.json", Object.keys(latest.cards).length, live.length);

done();
