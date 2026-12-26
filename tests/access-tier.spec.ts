import { readFileSync, readdirSync } from "node:fs";
import { check, checkTrue, done, section } from "./harness";
import { CalendarDate } from "@/core/time";
import { accessTier, normaliseCatalogTier, ACCESS_TIERS, type AccessCard } from "@/domain/scoring/access-tier";

const today = CalendarDate.parse("2026-12-24");
let n = 0;
const card = (tier: string | null, over: Partial<AccessCard> = {}, fee: number | null = 2500): AccessCard => ({
  accountId: `a${++n}`,
  name: `Card ${n}`,
  isClosed: false,
  isAddOn: false,
  activeWithinWindow: true,
  catalog: { name: `Product ${n}`, tier, annualFeeInr: fee },
  ...over,
});
const tierOf = (cards: AccessCard[]) => accessTier(cards, today).tier;
const reasons = (cards: AccessCard[]) => accessTier(cards, today).excluded.map((e) => e.reason);

section("normalisation");
check("entry", normaliseCatalogTier("entry"), "ENTRY");
check("super-premium", normaliseCatalogTier("super-premium"), "SUPER_PREMIUM");
check("invite-only, case and space tolerant", normaliseCatalogTier(" Invite-Only "), "INVITE_ONLY");
check("unknown string is null", normaliseCatalogTier("platinum"), null);
check("null is null", normaliseCatalogTier(null), null);
checkTrue("order is ENTRY < … < INVITE_ONLY", ACCESS_TIERS.join(",") === "ENTRY,MID,PREMIUM,SUPER_PREMIUM,INVITE_ONLY");

section("max, never count");
check("single premium", tierOf([card("premium")]), "PREMIUM");
check("max of mixed", tierOf([card("entry"), card("super-premium"), card("mid")]), "SUPER_PREMIUM");
const one = [card("mid")];
check("more lower cards never raise", tierOf([...one, card("entry"), card("entry"), card("entry"), card("mid")]), tierOf(one));
const r = accessTier([card("entry"), card("premium", { name: "Gold" })], today);
check("basis card is the max", r.tier !== null && r.basisCard.name, "Gold");

section("exclusions");
check("no cards", tierOf([]), null);
check("closed excluded", tierOf([card("invite-only", { isClosed: true }), card("entry")]), "ENTRY");
check("closed reason", reasons([card("premium", { isClosed: true })])[0], "closed card");
check("add-on excluded", tierOf([card("super-premium", { isAddOn: true }), card("mid")]), "MID");
check("add-on reason", reasons([card("premium", { isAddOn: true })])[0], "add-on card");
check("inactive excluded", tierOf([card("premium", { activeWithinWindow: false })]), null);
check("inactive reason", reasons([card("premium", { activeWithinWindow: false })])[0], "no activity in 12 months");
check("unknown activity skips rule", tierOf([card("premium", { activeWithinWindow: null })]), "PREMIUM");
check("unknown add-on skips rule", tierOf([card("premium", { isAddOn: null })]), "PREMIUM");
check("unknown tier not counted", tierOf([card("platinum")]), null);
check("unknown tier reason", reasons([card(null)])[0], "tier not known");
check("unlinked card reason", reasons([card("mid", { catalog: null })])[0], "not matched to a catalog card");
const none = accessTier([card(null)], today);
checkTrue("no eligible gives a reason", none.tier === null && none.reason.length > 0);

section("lifetime-free cap");
check("LTF premium counts as mid", tierOf([card("premium", {}, 0)]), "MID");
check("LTF entry stays entry", tierOf([card("entry", {}, 0)]), "ENTRY");
check("unknown fee is not LTF", tierOf([card("premium", {}, null)]), "PREMIUM");
const ltf = accessTier([card("super-premium", {}, 0)], today);
checkTrue("LTF reason stated", ltf.tier !== null && ltf.reasons.some((x) => /one tier lower/.test(x)));

section("isolation");
const scoring = readdirSync("src/domain/scoring").filter((f) => /^(composite|score-card|tier-history|tiers|indicators)\b/.test(f));
for (const f of scoring) checkTrue(`${f} does not import access-tier`, !readFileSync(`src/domain/scoring/${f}`, "utf8").includes("access-tier"));
const src = readFileSync("src/domain/scoring/access-tier.ts", "utf8");
checkTrue("no income or percentile computed", !/percentile\s*\(|income\s*[:=]/i.test(src));

done();
