/**
 * Account detail insights are scoped to the one account asked for and come
 * from its own movements (money-pages-v3-redesign §6). Uses a fake query so the
 * figures are exact; nothing is specific to any bank.
 */
import { UserId } from "@/core/kernel";
import { AccountDetailInsights } from "@/app/account-detail-insights.usecases";
import type { AnalyticsQuery } from "@/app/account-analytics.usecases";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
}

const mv = (accountId: string, date: string, amount: bigint, cat: string | null = null) => ({
  accountId, date, amount, description: "x", categoryCode: cat, categoryName: cat, external: true,
});

const fake: AnalyticsQuery = {
  accounts: async () => [],
  load: async (_u, ids) => {
    check("loads only the requested account", ids.length === 1 && ids[0] === "acc-a", ids.join(","));
    return {
      openings: new Map([["acc-a", 100000n]]),
      deltas: [
        { accountId: "acc-a", date: "2026-12-01", delta: 500000n },
        { accountId: "acc-a", date: "2026-12-10", delta: -120000n },
      ],
      movements: [
        mv("acc-a", "2026-12-01", 500000n),
        mv("acc-a", "2026-12-10", -80000n, "Food"),
        mv("acc-a", "2026-12-10", -40000n, "Fuel"),
        mv("acc-a", "2026-11-05", -30000n, "Food"),
        mv("acc-b", "2026-12-03", -999999n, "Rent"),
      ],
      firstDate: "2026-11-05",
    };
  },
};

async function main() {
  const view = await new AccountDetailInsights(fake).execute({
    userId: UserId.from("u1"),
    accountId: "acc-a",
    asOf: "2026-12-30",
  });
  check("six months of flows", view.flows.length === 6, String(view.flows.length));
  check("ends on the as-of month", view.month === "2026-12" && view.flows[5].month === "2026-12");
  check("current in", view.current.in === "500000", view.current.in);
  check("current out", view.current.out === "120000", view.current.out);
  check("kept share", view.current.keptShare === 0.76, String(view.current.keptShare));
  check("November out counted", view.flows[4].out === "30000", view.flows[4].out);
  check("other account ignored", !view.categories.some((c) => c.name === "Rent"));
  check("largest category first", view.categories[0]?.name === "Food", view.categories[0]?.name);
  check("90-day change", view.change90 === "380000", view.change90);
  check("90-day low", view.low90 === "100000", view.low90);
  if (failures) { console.log(`${failures} FAILED`); process.exit(1); }
  console.log("ALL PASS");
}
void main();
