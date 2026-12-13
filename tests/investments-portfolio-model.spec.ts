import { Money } from "@/core/money";
import type { MarketInstrument } from "@/domain/instruments";
import { ASSET_GROUPS } from "@/domain/asset-groups";
import { parseFilters, portfolioView, UNASSIGNED, type PositionInput } from "../app/(root)/investments/portfolio-model";
import { check, checkDeep, done, section } from "./harness";

const r = (v: string) => Money.fromRupees(v);
/** Only what groupOf and platformOf read. */
const inst = (kind: string, platform: string | null, gold = false) =>
  ({ kind, institutionId: platform ? { value: platform } : null, taxProfile: () => ({ category: gold ? "GOLD" : "EQUITY" }) }) as unknown as MarketInstrument;
const pos = (id: string, kind: string, platform: string | null, cost: string, value: string | null, gold = false): PositionInput => ({
  instrumentId: { value: id }, instrument: inst(kind, platform, gold), label: id,
  reportingCostBasis: r(cost), reportingMarketValue: value === null ? null : r(value), isStale: false,
});

const positions = [
  pos("INFY", "LISTED_EQUITY", "groww", "1000", "1200"),
  pos("PPFAS", "MUTUAL_FUND", "groww", "5000", "6000"),
  pos("TCS", "LISTED_EQUITY", "zerodha", "2000", "1800"),
  pos("GOLD", "DIGITAL_GOLD", "safegold", "3000", "3300", true),
  pos("ORPHAN", "LISTED_EQUITY", null, "100", "110"),
];
const names = [{ id: "groww", name: "Groww" }, { id: "zerodha", name: "Zerodha" }, { id: "safegold", name: "SafeGold" }];

section("no filter");
const all = portfolioView(positions, names, { platform: null, group: null });
check("value total", all.totals.value?.minor, r("12410").minor);
check("gain", all.totals.gain?.minor, r("1310").minor);
checkDeep("platforms largest first, unassigned last", all.platforms.map((p) => p.name), ["Groww", "SafeGold", "Zerodha", "Unassigned"]);
check("groww has 2 holdings", all.platforms[0].holdings, 2);
check("five rows", all.holdings.length, 5);

section("platform filter");
const g = portfolioView(positions, names, { platform: "groww", group: null });
check("groww total", g.totals.value?.minor, r("7200").minor);
check("cards still list every platform", g.platforms.length, 4);
check("groww marked selected", g.platforms.find((p) => p.id === "groww")?.selected, true);
checkDeep("group chips limited to groww", g.groups.map((c) => c.label).sort(), ["Equity", "Mutual funds"]);

section("asset-class filter");
const eq = portfolioView(positions, names, { platform: null, group: "EQUITY" });
check("equity rows", eq.holdings.length, 3);
checkDeep("cards limited to platforms holding equity", eq.platforms.map((p) => p.id), ["zerodha", "groww", UNASSIGNED]);

section("unpriced makes totals unknown, not lighter");
const withUnpriced = portfolioView([...positions, pos("X", "LISTED_EQUITY", "groww", "10", null)], names, { platform: null, group: null });
check("total unknown", withUnpriced.totals.value, null);
check("counted", withUnpriced.unpricedCount, 1);
check("groww card unknown", withUnpriced.platforms.find((p) => p.id === "groww")?.value, null);

section("filters from the URL");
checkDeep("valid", parseFilters({ platform: "groww", group: "EQUITY" }, ASSET_GROUPS), { platform: "groww", group: "EQUITY" });
check("unknown group dropped", parseFilters({ group: "NOPE" }, ASSET_GROUPS).group, null);
check("array takes the first", parseFilters({ platform: ["a", "b"] }, ASSET_GROUPS).platform, "a");
done();
