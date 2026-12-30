/**
 * Application navigation, in one place.
 *
 * Moved out of v1's `lib/constants.ts` (a 410-line grab bag) so the route list
 * lives next to the UI that renders it. Every href here must be a real route:
 * `tests/layout.spec.ts` has no opinion on nav, but a dead sidebar link is the
 * most visible kind of rot, so keep this in step with `app/(root)/`.
 */

import {
  Smartphone,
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
  type LucideIcon,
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
      { href: "/gadgets", label: "Gadgets", icon: Smartphone },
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

type SearchItem = { href: string; label: string; icon: LucideIcon; keywords?: readonly string[] };

/** Pages that are tabs or sub-pages, so not in the sidebar, but worth jumping to. */
const SEARCH_EXTRA: Readonly<Record<string, readonly SearchItem[]>> = {
  Investments: [
    { href: "/investments/holdings", label: "Holdings", icon: LineChart, keywords: ["stocks", "mutual funds", "gold"] },
    { href: "/investments/analysis", label: "Investment analytics", icon: TrendingUp, keywords: ["returns", "xirr", "performance", "score"] },
    { href: "/investments/schedules", label: "Investment schedules", icon: CalendarClock, keywords: ["sip"] },
    { href: "/investments/compare", label: "Compare investments", icon: ChartPie },
  ],
  Debt: [{ href: "/loans/payoff", label: "Loan payoff", icon: HandCoins, keywords: ["prepay", "emi"] }],
  Earnings: [
    { href: "/earnings/income", label: "Income", icon: Banknote, keywords: ["salary"] },
    { href: "/earnings/career", label: "Career", icon: Banknote, keywords: ["ctc", "salary"] },
    { href: "/earnings/journal", label: "Money journal", icon: Banknote },
    { href: "/earnings/journal/cycles", label: "Salary cycles", icon: Banknote },
  ],
  Account: [{ href: "/settings/integrations/wallet", label: "Wallet sync", icon: Repeat, keywords: ["budgetbakers", "connect"] }],
};
/** Other words people type for a sidebar page. */
const SEARCH_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  "/dashboard": ["dashboard", "home", "networth"], "/cards": ["credit card", "credit cards"], "/transactions": ["expenses", "spending"], "/insurance": ["policy", "policies"],
  "/deposits": ["fd", "rd", "ppf", "epf", "nps"], "/commitments": ["subscriptions"],
  "/standing": ["score", "badges"], "/loans": ["emi"], "/imports": ["imports", "statement", "upload"], "/investments/history": ["tax", "capital gains", "realized gains"],
  "/assets": ["property", "gold"], "/settings/cpi": ["inflation"],
};

/** Quick search destinations. Pages only: a link here must never perform an action (DESIGN D6). */
export const SEARCH_GROUPS: readonly { label: string; items: readonly SearchItem[] }[] = NAV_GROUPS.map((group) => ({
  label: group.label,
  items: [
    ...group.items.map((item) => ({ ...item, keywords: SEARCH_KEYWORDS[item.href] })),
    ...(SEARCH_EXTRA[group.label] ?? []),
  ],
}));

/** Quick search order: the page's own name first, then a word in it, then its other words. 0 hides the page. */
export function searchRank(label: string, search: string, keywords: readonly string[] = []): number {
  const query = search.trim().toLowerCase();
  const name = label.toLowerCase();
  const other = keywords.map((word) => word.toLowerCase());
  if (query === "" || name === query) return 1;
  if (name.startsWith(query)) return 0.9;
  if (other.includes(query)) return 0.8;
  if (name.includes(` ${query}`)) return 0.7;
  if (other.some((word) => word.startsWith(query) || word.includes(` ${query}`))) return 0.6;
  if (name.includes(query)) return 0.5;
  const words = [name, ...other].join(" ").split(/[^a-z0-9]+/);
  return query.includes(" ") && query.split(/\s+/).every((part) => words.some((word) => word.startsWith(part))) ? 0.4 : 0;
}

/** The groups to show for what is typed, best match first. Empty query: everything, in sidebar order. */
export function searchPages(query: string): typeof SEARCH_GROUPS {
  if (query.trim() === "") return SEARCH_GROUPS;
  const rank = (item: SearchItem) => searchRank(item.label, query, item.keywords);
  return SEARCH_GROUPS
    .map((group) => ({ ...group, items: group.items.filter((item) => rank(item) > 0).sort((a, b) => rank(b) - rank(a)) }))
    .filter((group) => group.items.length > 0)
    .sort((a, b) => rank(b.items[0]) - rank(a.items[0]));
}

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
