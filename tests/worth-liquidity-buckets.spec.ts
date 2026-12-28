/** Worth view-model: liquidity buckets, allocation shares, URL state, reallocation impact, horizon selection policy. */
import { Money } from "@/core/money";
import type { WorthBreakdown } from "@/domain/horizon";
import type { HorizonReallocationImpact, WorthLine } from "@/app/investment-plans.usecases";
import { AllocationShareFormatter, LiquidityBucketBuilder } from "../app/(root)/worth/_model/liquidity-bucket-builder";
import { WorthViewState } from "../app/(root)/worth/_model/worth-view-state";
import { ReallocationImpactPresenter } from "../app/(root)/worth/_model/reallocation-impact-presenter";
import { HorizonSelectionPolicy } from "../app/(root)/worth/_model/horizon-selection-policy";
import { check, checkTrue, done, section } from "./harness";

const r = (v: string) => Money.fromRupees(v);
const line = (over: Partial<WorthLine> & Pick<WorthLine, "id" | "value">): WorthLine => ({
  kind: "ACCOUNT", name: over.id, side: "ASSET", group: "SAVINGS", horizon: "SHORT", source: "DEFAULT", atCost: false, ...over,
});
const lines: WorthLine[] = [
  line({ id: "a", value: r("100") }),
  line({ id: "b", value: r("300.50") }),
  line({ id: "fd", value: r("200"), horizon: "MID", group: "FIXED_DEPOSIT", source: "OWNER" }),
  line({ id: "epf", kind: "HOLDING", value: r("400"), horizon: "LONG" }),
  line({ id: "loan", value: r("50"), side: "LIABILITY", group: "LOAN", horizon: null, source: "NONE" }),
  line({ id: "card", value: r("0"), side: "LIABILITY", group: "CREDIT_CARD", horizon: null }),
  line({ id: "x", value: r("7"), horizon: null, source: "NONE" }),
];
const b: WorthBreakdown = {
  short: r("400.50"), mid: r("200"), long: r("400"), nearLiabilities: r("50"), longLiabilities: r("0"),
  net: r("550.50"), total: r("950.50"), unclassified: r("7"), unclassifiedCount: 1,
};

section("liquidity buckets");
const builder = new LiquidityBucketBuilder();
const buckets = builder.build(b, lines);
check("four buckets in order", buckets.map((v) => v.key).join(","), "SHORT,MID,LONG,LIABILITIES");
check("short lines largest first", buckets[0].lines.map((l) => l.id).join(","), "b,a");
check("card sits with Liabilities", buckets[3].lines.map((l) => l.id).join(","), "loan,card");
check("card labelled paid off", buckets[3].lines[1].note, "CREDIT CARD · paid off");
check("owner choice labelled", buckets[1].lines[0].note, "FIXED DEPOSIT · your choice");
check("liabilities total from breakdown", buckets[3].total.toDecimalString(), "50.00");
check("shares sum to ≤ 10000 bp", buckets.reduce((s, v) => s + v.shareBasisPoints, 0) <= 10000, true);
check("short share bp (400.50 / 1050.50)", buckets[0].shareBasisPoints, 3812);
check("unclassified kept out", builder.unclassified(lines).map((l) => l.id).join(","), "x");
check("zero gross → zero shares", builder.build({ ...b, short: r("0"), mid: r("0"), long: r("0"), nearLiabilities: r("0") }, []).every((v) => v.shareBasisPoints === 0), true);

section("share formatting");
const share = new AllocationShareFormatter();
check("rounded percent", share.percent(3812), "38%");
check("sliver", share.percent(10), "<1%");
check("zero", share.percent(0), "0%");

section("url state");
const url = WorthViewState.parse({ basis: "nominal", worth: "total", panel: "mid", reallocate: "HOLDING:abc" });
check("basis total", url.basis, "total");
check("panel upper-cased", url.panel, "MID");
check("reallocation target parsed", JSON.stringify(url.reallocation), '{"kind":"HOLDING","id":"abc"}');
check("basis param kept on toggle", url.basisHref("net"), "/worth?basis=nominal&worth=net");
check("closing panel drops reallocate", url.panelHref(null), "/worth?basis=nominal&worth=total");
check("reallocate href", url.reallocateHref("MID", { kind: "ACCOUNT", id: "q" }), "/worth?basis=nominal&worth=total&panel=MID&reallocate=ACCOUNT%3Aq");
check("bad panel ignored", WorthViewState.parse({ panel: "BOGUS" }).panel, null);
check("legacy ?sheet= no longer opens a panel", WorthViewState.parse({ sheet: "MID" }).panel, null);
check("liabilities panel parsed", WorthViewState.parse({ panel: "liabilities" }).panel, "LIABILITIES");
check("reallocate without panel ignored", WorthViewState.parse({ reallocate: "ACCOUNT:a" }).reallocation, null);
check("bad kind rejected", WorthViewState.parseTarget("USER:a"), null);
check("empty id rejected", WorthViewState.parseTarget("ACCOUNT:"), null);
check("default basis net", WorthViewState.parse({}).basis, "net");

section("reallocation impact");
const preview: HorizonReallocationImpact = {
  net: { before: r("550.50"), after: r("150.50") }, total: { before: r("950.50"), after: r("950.50") },
  line: { name: "Big FD", side: "ASSET", value: r("400") }, from: "MID", to: "LONG", source: "DEFAULT",
  defaultHorizon: "MID", expected: { horizon: null, version: "v7" },
};
const view = new ReallocationImpactPresenter().present(preview);
check("net change down with ▼", view.net.change, "▼ ₹400.00");
check("net direction", view.net.direction, "down");
check("total unchanged", view.total.change, null);
check("expected echoed", JSON.stringify(view.expected), '{"horizon":null,"version":"v7"}');
checkTrue("plain strings only", typeof view.net.before === "string" && typeof view.lineValue === "string");

section("horizon selection policy");
const policy = new HorizonSelectionPolicy();
check("same horizon disabled", policy.changes("MID", { from: "MID", source: "DEFAULT" }), false);
check("other horizon allowed", policy.changes("LONG", { from: "MID", source: "DEFAULT" }), true);
check("reset only for owner choice", policy.changes("DEFAULT", { from: "MID", source: "DEFAULT" }), false);
check("reset allowed for owner choice", policy.changes("DEFAULT", { from: "LONG", source: "OWNER" }), true);
check("unset starts on DEFAULT", policy.initial(null), "DEFAULT");

done();
