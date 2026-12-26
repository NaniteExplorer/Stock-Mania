/**
 * Lifetime access-tier history — pure domain (access-tier-history.md step 3).
 * Unit cases plus seeded properties: order independence, tombstone/duplicate immunity,
 * max-monotonicity, idempotent backfill, contiguous intervals, confidence floor.
 */
import { CalendarDate } from "@/core/time";
import { catalogResolver } from "@/domain/card-catalog-editions";
import {
  accessTierTimeline,
  cardStatesAt,
  lowestPrecision,
  peakLifetime,
  proposeBackfill,
  timeAtTier,
  ACCESS_TIER_RULES_VERSION,
  type ActivityMonth,
  type CardLifecycleEvent,
  type Precision,
  type TierInterval,
} from "@/domain/scoring/access-tier-history";
import { ACCESS_TIERS } from "@/domain/scoring/access-tier";
import { assertProperty, check, checkDeep, checkTrue, done, section, type Rng } from "./harness";

const on = CalendarDate.parse;
const card = (name: string, tier: string, fee = 2500) => ({ name, tier, annualFeeInr: fee, status: "active" });
const catalog = catalogResolver([
  { edition: "2020-01-01", cards: { regalia: card("Regalia", "premium"), infinia: card("Infinia", "super-premium", 12500), millennia: card("Millennia", "mid", 1000), ltf: card("LTF Platinum", "premium", 0), entry: card("Entry", "entry", 500) } },
  { edition: "2027-06-01", cards: { regalia: card("Regalia", "mid"), infinia: card("Infinia", "super-premium", 12500), millennia: card("Millennia", "mid", 1000), ltf: card("LTF Platinum", "premium", 0), entry: card("Entry", "entry", 500) } },
]);

let seq = 0;
const ev = (accountId: string, kind: CardLifecycleEvent["kind"], date: string, extra: Partial<CardLifecycleEvent> = {}): CardLifecycleEvent => ({
  id: `e${++seq}`, accountId, kind, effectiveOn: on(date), precision: "EXACT", productId: null, isAddOn: null, ...extra,
});
/** Every month from..through covered, with a posting each month unless listed idle. */
function months(accountId: string, from: string, through: string, idle: (m: string) => boolean = () => false): ActivityMonth[] {
  const out: ActivityMonth[] = [];
  for (let m = on(`${from}-01`); m.isOnOrBefore(on(`${through}-01`)); m = m.plusMonths(1)) {
    out.push({ accountId, month: m.toMonthKey(), postings: idle(m.toMonthKey()) ? 0 : 3, covered: true });
  }
  return out;
}
const tiers = (xs: readonly TierInterval[]) => xs.map((i) => `${i.from}:${i.tier ?? "-"}`).join(" ");
const UNTIL = on("2028-01-31");

section("product change mid-life raises the tier from that date only");
{
  const events = [ev("A", "OPENED", "2021-03-10", { productId: "regalia" }), ev("A", "PRODUCT_CHANGED", "2023-05-01", { productId: "infinia" })];
  const t = accessTierTimeline(events, months("A", "2021-03", "2028-01"), catalog, UNTIL);
  check("steps", tiers(t), "2021-03-10:PREMIUM 2023-05-01:SUPER_PREMIUM 2027-06-01:SUPER_PREMIUM");
  check("a new catalog edition starts a new interval (stamped with its version)", t[2].catalogVersion, "2027-06-01");
  check("open-ended last interval", t[t.length - 1].to, null);
  check("first interval ends at the change", t[0].to?.toString(), "2023-05-01");
  check("rules version stamped", t[0].rulesVersion, ACCESS_TIER_RULES_VERSION);
  check("basis product", t[1].basis?.productName, "Infinia");
  checkDeep("change events attached", t.map((i) => i.changeEventIds.length), [1, 1, 0]);
}

section("closing the basis card drops to the next card");
{
  const events = [ev("A", "OPENED", "2021-01-05", { productId: "infinia" }), ev("B", "OPENED", "2021-02-01", { productId: "millennia" }), ev("A", "CLOSED", "2024-08-15")];
  const t = accessTierTimeline(events, [...months("A", "2021-01", "2024-08"), ...months("B", "2021-02", "2028-01")], catalog, UNTIL);
  check("steps", tiers(t).replace(/ 2021-02-01:SUPER_PREMIUM/, ""), "2021-01-05:SUPER_PREMIUM 2024-08-15:MID 2027-06-01:MID");
  checkTrue("closed card listed as excluded", t[t.length - 1].excluded.some((x) => x.accountId === "A" && x.reason === "closed card"));
}

section("add-on excluded; ADDON_SET flips it");
{
  const events = [ev("A", "OPENED", "2022-01-01", { productId: "infinia", isAddOn: true }), ev("B", "OPENED", "2022-01-01", { productId: "millennia" }), ev("A", "ADDON_SET", "2023-01-01", { isAddOn: false })];
  const t = accessTierTimeline(events, [...months("A", "2022-01", "2028-01"), ...months("B", "2022-01", "2028-01")], catalog, UNTIL);
  check("steps", tiers(t), "2022-01-01:MID 2023-01-01:SUPER_PREMIUM 2027-06-01:SUPER_PREMIUM");
}

section("12-month inactivity flips; manual mark wins; reactivation restores");
{
  const idle = (m: string) => m >= "2023-01";
  const events = [ev("A", "OPENED", "2021-01-01", { productId: "infinia" }), ev("B", "OPENED", "2021-01-01", { productId: "millennia" })];
  const act = [...months("A", "2021-01", "2028-01", idle), ...months("B", "2021-01", "2028-01")];
  const t = accessTierTimeline(events, act, catalog, UNTIL);
  check("automatic flip 12 months after the last posting month", tiers(t), "2021-01-01:SUPER_PREMIUM 2024-01-01:MID 2027-06-01:MID");
  const manual = [...events, ev("A", "MARKED_INACTIVE", "2022-06-10"), ev("A", "REACTIVATED", "2022-09-01")];
  const m = accessTierTimeline(manual, act, catalog, UNTIL);
  check("manual mark takes precedence over the automatic rule", tiers(m), "2021-01-01:SUPER_PREMIUM 2022-06-10:MID 2022-09-01:SUPER_PREMIUM 2024-01-01:MID 2027-06-01:MID");
  check("uncovered months → unknown activity, ASSUMED, still counted", accessTierTimeline(events, [], catalog, on("2024-06-01")).at(-1)?.confidence, "ASSUMED");
}

section("lifetime-free downgrade per interval");
{
  const t = accessTierTimeline([ev("A", "OPENED", "2022-01-01", { productId: "ltf" })], months("A", "2022-01", "2028-01"), catalog, UNTIL);
  check("premium LTF counted as mid", t[0].tier, "MID");
}

section("catalog edition change re-tiers only after its date (point-in-time); current mode is a view");
{
  const events = [ev("A", "OPENED", "2021-01-01", { productId: "regalia" })];
  const act = months("A", "2021-01", "2028-01");
  const pit = accessTierTimeline(events, act, catalog, UNTIL);
  check("point-in-time", tiers(pit), "2021-01-01:PREMIUM 2027-06-01:MID");
  checkDeep("catalog versions stamped", pit.map((i) => i.catalogVersion), ["2020-01-01", "2027-06-01"]);
  const cur = accessTierTimeline(events, act, catalog, UNTIL, { catalogMode: "current" });
  check("current-catalog view", tiers(cur), "2021-01-01:MID");
  check("current view stamped with latest edition", cur[0].catalogVersion, "2027-06-01");
  const early = accessTierTimeline([ev("A", "OPENED", "2018-01-01", { productId: "regalia" })], months("A", "2018-01", "2019-12"), catalog, on("2019-12-31"));
  check("before the first edition → ASSUMED", early[0].confidence, "ASSUMED");
}

section("peak lifetime never decays; time at tier; cardStatesAt");
{
  const events = [ev("A", "OPENED", "2021-01-01", { productId: "infinia" }), ev("B", "OPENED", "2021-01-01", { productId: "millennia" }), ev("A", "CLOSED", "2023-01-01")];
  const act = [...months("A", "2021-01", "2022-12"), ...months("B", "2021-01", "2028-01")];
  const t = accessTierTimeline(events, act, catalog, UNTIL);
  const peak = peakLifetime(t);
  check("peak tier kept after the card closed", peak?.tier, "SUPER_PREMIUM");
  check("peak since first reached", peak?.since.toString(), "2021-01-01");
  check("ASSUMED-only history has no peak", peakLifetime(accessTierTimeline(events, [], catalog, UNTIL)), null);
  const months2 = timeAtTier(t, UNTIL);
  check("about 24 months super-premium", months2.SUPER_PREMIUM, 24);
  checkTrue("mid months counted", months2.MID > 60);
  const states = cardStatesAt(events, act, catalog, on("2022-06-01"));
  check("cardStatesAt → existing accessTier() input", states.map((s) => `${s.accountId}:${s.catalog?.tier}:${s.isClosed}`).join(","), "A:super-premium:false,B:mid:false");
  check("an ASSUMED lower card does not hatch a confirmed higher basis", accessTierTimeline([ev("A", "OPENED", "2021-01-01", { productId: "infinia" }), ev("B", "OPENED", "2021-01-01", { productId: "millennia", precision: "ASSUMED" })], act, catalog, on("2022-01-01"))[0].confidence, "EXACT");
  check("no events → empty timeline", accessTierTimeline([], [], catalog, UNTIL).length, 0);
}

section("backfill proposes, never EXACT, and is idempotent");
{
  const accounts = [
    { accountId: "A", name: "HDFC", isClosed: false, walletImported: false, firstPosting: on("2022-03-14"), lastPosting: on("2026-12-01"), currentProductId: "infinia" },
    { accountId: "B", name: "SBI", isClosed: true, walletImported: false, firstPosting: on("2020-01-02"), lastPosting: on("2023-04-30"), currentProductId: null },
    { accountId: "C", name: "Axis", isClosed: false, walletImported: true, firstPosting: on("2025-07-19"), lastPosting: on("2026-12-01"), currentProductId: "millennia" },
    { accountId: "D", name: "Empty", isClosed: true, walletImported: false, firstPosting: null, lastPosting: null, currentProductId: "entry" },
  ];
  const first = proposeBackfill({ accounts, existing: [] });
  check("proposal keys", first.map((p) => p.key).join(","), "A:OPENED,B:OPENED,B:CLOSED,C:OPENED");
  checkTrue("nothing proposed as EXACT", first.every((p) => p.precision !== "EXACT"));
  check("bank-account OPENED is ASSUMED (product only proven today)", first[0].precision, "ASSUMED");
  check("closed → day after last posting, INFERRED", `${first[2].effectiveOn}:${first[2].precision}`, "2023-05-01:INFERRED");
  check("wallet import → month start, MONTH", `${first[3].effectiveOn}:${first[3].precision}:${first[3].source}`, "2025-07-01:MONTH:WALLET_IMPORT");
  checkTrue("unlinked card needs a product", first[1].needsProduct);
  const accepted = first.map((p, i) => ({ id: `acc${i}`, accountId: p.accountId, kind: p.kind, effectiveOn: p.effectiveOn, precision: p.precision, productId: p.productId ?? "entry", isAddOn: null }) as CardLifecycleEvent);
  check("re-running after acceptance proposes nothing", proposeBackfill({ accounts, existing: accepted }).length, 0);
  check("tombstoned events are proposed again", proposeBackfill({ accounts, existing: accepted.map((e) => ({ ...e, deleted: true })) }).length, 4);
}

/* ═══ Properties ═══ */
const PRODUCTS = ["regalia", "infinia", "millennia", "ltf", "entry"];
const KINDS: CardLifecycleEvent["kind"][] = ["PRODUCT_CHANGED", "CLOSED", "MARKED_INACTIVE", "REACTIVATED", "ADDON_SET"];
const P: Precision[] = ["EXACT", "MONTH", "INFERRED", "ASSUMED"];
const pick = <T,>(rng: Rng, xs: readonly T[]) => xs[Math.floor(rng() * xs.length)];
const date = (rng: Rng) => CalendarDate.of(2019 + Math.floor(rng() * 9), 1 + Math.floor(rng() * 12), 1 + Math.floor(rng() * 28));

function genWorld(rng: Rng) {
  const events: CardLifecycleEvent[] = [];
  const activity: ActivityMonth[] = [];
  const n = 1 + Math.floor(rng() * 4);
  for (let c = 0; c < n; c++) {
    const id = `c${c}`;
    events.push({ id: `${id}-o`, accountId: id, kind: "OPENED", effectiveOn: date(rng), precision: pick(rng, P), productId: pick(rng, PRODUCTS), isAddOn: rng() < 0.2 ? true : null });
    const k = Math.floor(rng() * 4);
    for (let j = 0; j < k; j++) {
      const kind = pick(rng, KINDS);
      events.push({ id: `${id}-${j}`, accountId: id, kind, effectiveOn: date(rng), precision: pick(rng, P), productId: kind === "PRODUCT_CHANGED" ? pick(rng, PRODUCTS) : null, isAddOn: kind === "ADDON_SET" ? rng() < 0.5 : null });
    }
    for (let m = on("2019-01-01"); m.isBefore(on("2028-01-01")); m = m.plusMonths(1)) {
      if (rng() < 0.7) activity.push({ accountId: id, month: m.toMonthKey(), postings: rng() < 0.6 ? 2 : 0, covered: rng() < 0.9 });
    }
  }
  return { events, activity };
}
const shuffle = <T,>(rng: Rng, xs: readonly T[]) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const sig = (t: readonly TierInterval[]) => JSON.stringify(t.map((i) => [i.from.toString(), i.to?.toString() ?? null, i.tier, i.basis?.accountId ?? null, i.confidence, i.catalogVersion, i.changeEventIds.join("|")]));
const RUNS = 150;
const tierAt = (t: readonly TierInterval[], d: CalendarDate) => t.find((i) => i.from.isOnOrBefore(d) && (i.to === null || d.isBefore(i.to)))?.tier ?? null;
const rank = (x: (typeof ACCESS_TIERS)[number] | null) => (x === null ? -1 : ACCESS_TIERS.indexOf(x));

section("properties");
assertProperty("replay determinism + order independence (shuffled events)", (rng) => ({ w: genWorld(rng), seed: rng() }), ({ w, seed }) => {
  let s = seed; const r: Rng = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  return sig(accessTierTimeline(w.events, w.activity, catalog, UNTIL)) === sig(accessTierTimeline(shuffle(r, w.events), shuffle(r, w.activity), catalog, UNTIL));
}, RUNS);
assertProperty("duplicates and tombstoned copies have no effect", genWorld, (w) => {
  const noise = [...w.events, ...w.events, ...w.events.map((e) => ({ ...e, id: `${e.id}-dead`, deleted: true }))];
  return sig(accessTierTimeline(w.events, w.activity, catalog, UNTIL)) === sig(accessTierTimeline(noise, w.activity, catalog, UNTIL));
}, RUNS);
assertProperty("adding a lower-tier card never raises any interval", genWorld, (w) => {
  const base = accessTierTimeline(w.events, w.activity, catalog, UNTIL);
  const more = accessTierTimeline([...w.events, { id: "low", accountId: "low", kind: "OPENED", effectiveOn: on("2019-01-01"), precision: "EXACT", productId: "entry", isAddOn: null }], w.activity, catalog, UNTIL);
  // The added card is ENTRY: wherever the base already had a tier, the result is identical.
  for (let d = on("2019-01-01"); d.isBefore(UNTIL); d = d.plusMonths(1)) {
    const b = tierAt(base, d), m = tierAt(more, d);
    if (b !== null && rank(m) > rank(b)) return false;
    if (b === null && m !== null && m !== "ENTRY") return false;
  }
  return true;
}, RUNS);
assertProperty("intervals are contiguous and non-overlapping", genWorld, (w) => {
  const t = accessTierTimeline(w.events, w.activity, catalog, UNTIL);
  return t.every((i, k) => (k === t.length - 1 ? i.to === null : i.to !== null && i.to.equals(t[k + 1].from) && i.from.isBefore(i.to)));
}, RUNS);
assertProperty("interval confidence ≤ the basis card's open/close/product confidence and the catalog's", genWorld, (w) => {
  const t = accessTierTimeline(w.events, w.activity, catalog, UNTIL);
  return t.every((i) => {
    if (i.basis === null) return true;
    const born = w.events.filter((e) => e.accountId === i.basis!.accountId && (e.kind === "OPENED" || e.kind === "PRODUCT_CHANGED")).map((e) => e.effectiveOn).sort((a, b) => a.compareTo(b))[0];
    const inForce = w.events
      .filter((e) => e.accountId === i.basis!.accountId && e.effectiveOn.isOnOrBefore(i.from) && born && e.effectiveOn.isOnOrAfter(born) && (e.kind === "OPENED" || e.kind === "ADDON_SET" || e.kind === "MARKED_INACTIVE"))
      .map((e) => e.precision);
    if (catalog(i.from).assumed) inForce.push("ASSUMED");
    return inForce.length === 0 || P.indexOf(i.confidence) >= P.indexOf(lowestPrecision(inForce));
  });
}, RUNS);
assertProperty("proposeBackfill twice equals once (after acceptance)", genWorld, (w) => {
  const accounts = [...new Set(w.events.map((e) => e.accountId))].map((id, k) => ({ accountId: id, name: id, isClosed: k % 2 === 0, walletImported: k % 3 === 0, firstPosting: on("2020-01-01"), lastPosting: on("2025-01-01"), currentProductId: "regalia" }));
  const once = proposeBackfill({ accounts, existing: [] });
  const accepted = once.map((p) => ({ id: p.key, accountId: p.accountId, kind: p.kind, effectiveOn: p.effectiveOn, precision: p.precision, productId: p.productId, isAddOn: null }) as CardLifecycleEvent);
  return proposeBackfill({ accounts, existing: accepted }).length === 0 && JSON.stringify(proposeBackfill({ accounts, existing: [] })) === JSON.stringify(once);
}, RUNS);

done();
