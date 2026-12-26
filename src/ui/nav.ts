/**
 * Application navigation, in one place.
 *
 * Moved out of v1's `lib/constants.ts` (a 410-line grab bag) so the route list
 * lives next to the UI that renders it. Every href here must be a real route:
 * `tests/layout.spec.ts` has no opinion on nav, but a dead sidebar link is the
 * most visible kind of rot, so keep this in step with `app/(root)/`.
 */

import {
  LayoutDashboard,
  Scale,
  Activity,
  ArrowLeftRight,
  CalendarClock,
  Settings,
  Landmark,
  LineChart,
  PiggyBank,
  Wallet,
  Upload,
  Gem,
  CreditCard,
  Building2,
  TrendingUp,
  Coins,
  HandCoins,
  Users,
  Banknote,
  ShieldCheck,
  Repeat,
  Gauge,
  Radar,
  Percent,
  ChartPie,
} from "lucide-react";

/**
 * Sidebar navigation, grouped INDmoney-style. `NAV_ITEMS` (flat) is derived for
 * any consumer that just needs the full list (e.g. mobile menus).
 *
 * Grouping follows DESIGN.md §9c (D.2, binding): "Debt" holds exactly Cards and
 * Loans (Payoff is a tab of `/loans`, not an item); Deposits and Assets sit under
 * "Savings & assets"; Platforms stays under Investments. `/liabilities` is retired
 * and permanently redirects to `/loans` (`next.config.ts`), so it has no entry.
 *
 * §9c also puts three figures in the Debt group header (Total outstanding, Blended
 * rate, Monthly outgo). Total outstanding is rendered (Batch 5): the layout computes
 * it from the card and loan usecases via `src/ui/debt-header.ts`, and `Sidebar`
 * shows it under the Debt label, hidden when unknown. Blended rate and Monthly outgo
 * remain a recorded follow-up.
 *
 * "Earnings" holds the single Earnings hub entry (owner request 2026-12-23,
 * earnings-hub.md); Income and Career moved from Planning into its tabs.
 *
 * "Planning" is not placed by §9c; it holds the newer screens unchanged so that
 * no destination was dropped by the regroup.
 */
export const NAV_GROUPS = [
  {
    label: "Overview",
    items: [
      { href: "/dashboard", label: "Net Worth", icon: LayoutDashboard },
      { href: "/worth", label: "Worth", icon: Scale },
      { href: "/history", label: "History", icon: CalendarClock },
      { href: "/activity", label: "Activity", icon: Activity },
    ],
  },
  {
    label: "Cash & spending",
    items: [
      { href: "/accounts", label: "Accounts", icon: Landmark },
      { href: "/transactions", label: "Transactions", icon: ArrowLeftRight },
      { href: "/budgets", label: "Budgets", icon: Wallet },
      { href: "/imports", label: "Import", icon: Upload },
    ],
  },
  {
    label: "Investments",
    items: [
      { href: "/investments", label: "Investments", icon: LineChart },
      { href: "/investments/history", label: "Realised gains", icon: Coins },
      { href: "/platforms", label: "Platforms", icon: Building2 },
    ],
  },
  {
    label: "Savings & assets",
    items: [
      { href: "/deposits", label: "Deposits", icon: PiggyBank },
      { href: "/assets", label: "Assets", icon: Gem },
      { href: "/family", label: "Family", icon: Users },
    ],
  },
  {
    label: "Debt",
    items: [
      { href: "/cards", label: "Cards", icon: CreditCard },
      { href: "/loans", label: "Loans", icon: HandCoins },
    ],
  },
  {
    label: "Earnings",
    items: [
      // One hub, four URL tabs: Overview, Career, Journal, Income (earnings-hub.md D-EH1).
      // /income, /career and /journal redirect into their tabs (next.config.ts).
      { href: "/earnings", label: "Earnings", icon: Banknote },
    ],
  },
  {
    label: "Planning",
    items: [
      { href: "/insurance", label: "Insurance", icon: ShieldCheck },
      { href: "/commitments", label: "Commitments", icon: Repeat },
      { href: "/projection", label: "Projection", icon: TrendingUp },
      { href: "/standing", label: "Standing", icon: Gauge },
      { href: "/signals", label: "Signals", icon: Radar },
    ],
  },
  {
    label: "Account",
    items: [
      { href: "/settings", label: "Settings", icon: Settings },
      { href: "/settings/cpi", label: "Inflation (CPI)", icon: Percent },
      { href: "/settings/allocation", label: "Target allocation", icon: ChartPie },
    ],
  },
];

export const NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

/**
 * Primary destinations for the mobile bottom-nav; labels match the sidebar
 * (SHELL-006). Everything else, Settings included, is in its "More" sheet.
 */
export const MOBILE_NAV_ITEMS = [
  { href: "/dashboard", label: "Net Worth", icon: LayoutDashboard },
  { href: "/accounts", label: "Accounts", icon: Landmark },
  { href: "/investments", label: "Investments", icon: LineChart },
  { href: "/history", label: "History", icon: CalendarClock },
] as const;

/**
 * The nav href that is active for `pathname` (SHELL-003): the longest href that
 * equals the path or is a whole-segment prefix of it (`href + "/"`), so
 * `/investments/history` lights Realised gains, not Investments, and
 * `/settingsx` lights nothing. Null when no item matches.
 */
export function activeNavHref(pathname: string, hrefs: readonly string[] = NAV_ITEMS.map((item) => item.href)): string | null {
  let best: string | null = null;
  for (const href of hrefs) {
    const matches = pathname === href || pathname.startsWith(`${href}/`);
    if (matches && (best === null || href.length > best.length)) best = href;
  }
  return best;
}
