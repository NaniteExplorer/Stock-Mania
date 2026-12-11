/**
 * SHELL-003/005/006: the active nav item is the longest href that equals the path
 * or is a whole-segment prefix of it; every item has its own icon; the mobile bar
 * uses the sidebar's labels.
 */
import { MOBILE_NAV_ITEMS, NAV_ITEMS, activeNavHref } from "@/ui/nav";
import { check, checkTrue, done, section } from "./harness";

section("SHELL-003 active matching");
check("exact match", activeNavHref("/dashboard"), "/dashboard");
check("child of a single item", activeNavHref("/accounts/abc"), "/accounts");
check("longest prefix wins: /investments/history", activeNavHref("/investments/history"), "/investments/history");
check("longest prefix wins under it", activeNavHref("/investments/history/2025"), "/investments/history");
check("a holding stays under Investments", activeNavHref("/investments/123"), "/investments");
check("/settings/cpi lights CPI, not Settings", activeNavHref("/settings/cpi"), "/settings/cpi");
check("/settings alone lights Settings", activeNavHref("/settings"), "/settings");
check("no partial-segment match", activeNavHref("/settingsx"), null);
check("no partial-segment match for /loans", activeNavHref("/loansharks"), null);
check("unknown path matches nothing", activeNavHref("/nowhere"), null);
check("explicit list", activeNavHref("/a/b/c", ["/a", "/a/b", "/a/bc"]), "/a/b");

section("SHELL-005 distinct icons");
check("no icon is used twice", NAV_ITEMS.length, new Set(NAV_ITEMS.map((item) => item.icon)).size);

section("SHELL-006 mobile labels match the sidebar");
for (const item of MOBILE_NAV_ITEMS) {
  check(`${item.href} label`, item.label, NAV_ITEMS.find((nav) => nav.href === item.href)?.label);
}
checkTrue("CPI is named Inflation (CPI)", NAV_ITEMS.some((item) => item.href === "/settings/cpi" && item.label === "Inflation (CPI)"));

done();
