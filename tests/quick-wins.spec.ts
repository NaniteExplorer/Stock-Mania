/** Hide amounts, badges, recurring payment to commitment, quick search (quick-wins-privacy-badges-search.md). */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { Money } from "@/core/money";
import { stateSnapshot, type CardStanding } from "@/app/badges.usecases";
import { badgesHeld } from "@/domain/scoring/badges";
import type { Measurement } from "@/domain/scoring/composite";
import { maskSpans } from "@/ui/amount-mask";
import { NAV_ITEMS, SEARCH_GROUPS, searchPages, searchRank } from "@/ui/nav";
import { draftFrom, isTracked } from "../app/(root)/accounts/recurring-commitment";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const read = (path: string) => readFileSync(path, "utf8");
const rs = (value: string) => Money.fromRupees(value);

section("hide amounts: what is masked");
const masked = (...texts: string[]) => maskSpans(texts).map(({ index, start, end }) => texts[index].slice(start, end));
checkDeep("rupees and paise", masked("Paid ₹1,23,456.78 today"), ["₹1,23,456.78"]);
checkDeep("compact units", masked("₹2.48Cr and ₹12 L"), ["₹2.48Cr", "₹12 L"]);
checkDeep("dollars, codes and signs", masked("$1,200.50", "-₹500", "₹-500", "Rs. 40", "INR 75"), ["$1,200.50", "₹500", "₹-500", "Rs. 40", "INR 75"]);
checkDeep("a figure split across nodes", masked("₹", "1,03,640", "L", " saved"), ["1,03,640", "L"]);
checkDeep("React splitting the symbol from the number", masked("Spend ₹", "499.00", " a month"), ["499.00"]);
checkDeep("the number after the symbol, not later ones", masked("₹", "50 of 12 items"), ["50"]);
checkDeep("dates, percentages, counts and units stay", masked("26 Dec 2026", "12.5%", "14 accounts", "10.250 units", "••3348"), []);
checkDeep("a number after an unrelated node stays", masked("₹500", "2026"), ["₹500"]);
checkDeep("a range and other units", masked("₹1,000–2,000", "$3.2M", "₹40k"), ["₹1,000–2,000", "$3.2M", "₹40k"]);
const css = read("src/ui/shell/shell.module.css");
checkTrue("nothing shows before the mask starts", /html:not\(\[data-amounts\]\)\) \.shell:has\(\.amountsHidden\) \{ visibility: hidden; \}/.test(css));
checkTrue("the layout reads the remembered choice", read("app/(root)/layout.tsx").includes("cookies()).get(AMOUNTS_COOKIE)"));

checkTrue("the fallback cover reaches dialogs, sheets and toasts", /covered"\]\) :is\(\[role="dialog"\], \[role="alertdialog"\], dialog, \[data-sonner-toaster\]\)/.test(css));
// The mask finds money by its symbol, so money printed bare would stay readable.
const bareMoney = /\{[^{}]*(?:[Vv]alue|[Cc]ost|[Pp]rice\w*|[Pp]aid|taxDue|[Aa]mount|[Tt]otal|[Bb]alance|Minor)\??(?:\.toMoney\(\))?\.toDecimalString\(\)(?!\}g)/;
const screens = readdirSync("app/(root)", { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".tsx"));
const bare = screens.flatMap((file) => read(`app/(root)/${file}`).split("\n")
  .filter((line) => (bareMoney.test(line) && !/=\{|^\s*(?:const|let|if|return)\b|out\.|out\[/.test(line)) || /<t[dh][^>]*>\{[\w.]*Minor\}/.test(line) || /^\s*\{[\w.]*Minor(?: \?\? "—")?\}/.test(line))
  .map((line) => `${file}: ${line.trim()}`));
checkDeep("money is never printed without its symbol", bare, []);

// The same rule for sentences built outside the page files. Quantities, and invariant errors nobody is shown, are allowed.
const sources = ["src/app", "src/infra", "app"].flatMap((dir) => readdirSync(dir, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file)).map((file) => `${dir}/${file.replaceAll("\\", "/")}`)).concat("src/domain/tax.ts");
const quantity = /quantity|{(?:held|issued|accountedFor)\.|grams|units|ratio|factor|points|toDecimalString\(\)\} ?g\b/i;
const bareSentences = sources.flatMap((file) => read(file).split("\n").flatMap((line) => (line.match(/.?\$\{[^}]*toDecimalString\(\)\}(?: ?g\b)?/g) ?? [])
  .filter((part) => !part.startsWith("₹") && !quantity.test(part)).map((part) => `${file}: ${part}`)));
checkDeep("sentences print money with its symbol too", bareSentences, []);

const privacy = read("components/AmountPrivacy.tsx");
checkTrue("Back cannot restore a stale choice: the cookie decides", privacy.includes("useSyncExternalStore(onChoice, readChoice"));
checkTrue("selecting text does not reveal it", /html\[data-amounts\] body \{[^}]*\buser-select: none;/.test(read("app/globals.css")));

section("badges read states, and unknown earns nothing");
checkTrue("the empty seeded card group does not block the card badge", read("app/(root)/standing/page.tsx").includes('account.code.toString() !== "Liabilities:Credit Cards" ||'));
const measured = (value: number) => ({ state: "measured", value }) as unknown as Measurement;
const card = (over: Partial<CardStanding>, statement: Partial<Record<"opening" | "payments" | "refunds" | "totalDue", string>> = {}): CardStanding => ({
  settled: false, daysToDue: 5, ...over,
  statement: { opening: rs(statement.opening ?? "0"), payments: rs(statement.payments ?? "0"), refunds: rs(statement.refunds ?? "0"), totalDue: rs(statement.totalDue ?? "0") },
});
const held = (cards: readonly CardStanding[] | null, measurements: [string, Measurement][] = [], loans: Parameters<typeof stateSnapshot>[0]["loans"] = []) =>
  badgesHeld(stateSnapshot({ measurements: new Map(measurements), cards, loans })).map((badge) => badge.id);
checkDeep("no data, no badges", held(null), []);
checkDeep("no cards is not a badge", held([]), []);
checkDeep("cards unread is not a badge", held(null, [["runway-months", { state: "unknown", reason: "x" }]]), []);
checkDeep("settled card", held([card({ settled: true, daysToDue: -3 }, { totalDue: "900" })]), ["no-revolving-card"]);
checkDeep("billed, not due yet, last statement paid", held([card({}, { opening: "900", payments: "900", totalDue: "400" })]), ["no-revolving-card"]);
checkDeep("last statement not fully paid", held([card({}, { opening: "900", payments: "100", totalDue: "1200" })]), []);
checkDeep("one card past due spoils it", held([card({ settled: true }), card({ daysToDue: -1 }, { totalDue: "400" })]), []);
checkDeep("runway and health cover", held(null, [["runway-months", measured(6.2)], ["health-cover-present", measured(1)]]), ["runway-six", "health-covered"]);
checkDeep("declared absent is not cover", held(null, [["health-cover-present", { state: "declared-absent" } as Measurement]]), []);
const loan = { id: "a", name: "Car loan", used: true };
checkDeep("closed and repaid", held(null, [], [{ ...loan, isClosed: true, outstanding: rs("0") }]), ["loan-closed"]);
checkDeep("closed without ever being used earns nothing", held(null, [], [{ ...loan, used: false, isClosed: true, outstanding: rs("0") }]), []);
checkDeep("closed but still owing, or open at zero, earns nothing", held(null, [], [{ ...loan, isClosed: true, outstanding: rs("5") }, { ...loan, isClosed: false, outstanding: rs("0") }]), []);
const view = read("app/(root)/standing/standing-view.tsx");
check("shown whether scored or refused", view.match(/<Badges badges=/g)?.length, 2);
checkTrue("scored: behind the guess", view.indexOf("<GuessFirst") < view.lastIndexOf("<Badges badges="));

section("recurring payment to commitment");
const netflix = { label: "UPI-NETFLIX COM-8812", hits: 4, cadenceDays: 30, typical: "64900", annualCost: "789617", lastDate: "2026-12-05", nextExpected: "2027-01-04" };
const draft = draftFrom(netflix)!;
checkDeep("prefilled from the records", draft, { name: "UPI-NETFLIX COM-8812", cadence: "MONTHLY", startsOn: "2026-12-05", price: "649.00" });
checkDeep("cadences", [91, 182, 365].map((cadenceDays) => draftFrom({ ...netflix, cadenceDays })?.cadence), ["QUARTERLY", "HALF_YEARLY", "ANNUAL"]);
checkDeep("no weekly, 28-day, 84-day or odd gap", [7, 28, 45, 84, 120].map((cadenceDays) => draftFrom({ ...netflix, cadenceDays })), [null, null, null, null, null]);
const tracked = (over: object) => isTracked(netflix, draft, [{ name: "Netflix", cadence: "MONTHLY", priceMinor: "64900", ...over }]);
checkTrue("same name, cadence and price", tracked({}));
checkTrue("price not entered still matches", tracked({ priceMinor: null }));
checkTrue("a small price change still matches", tracked({ priceMinor: "69900" }));
checkTrue("another name, cadence or price does not", !tracked({ name: "Spotify" }) && !tracked({ cadence: "ANNUAL" }) && !tracked({ priceMinor: "19900" }));

checkTrue("an unchanged name matches even when every word is generic", ["SBI CARD PAYMENT", "ACH/HDFC BANK LTD/1234", "Paytm autopay"].every((label) => {
  const line = { ...netflix, label };
  return isTracked(line, draftFrom(line)!, [{ name: label, cadence: "MONTHLY", priceMinor: "64900" }]);
}));
const nextMonth = { ...netflix, label: "ACH/HDFC BANK LTD/5678" };
checkTrue("a changed reference number still matches", isTracked(nextMonth, draftFrom(nextMonth)!, [{ name: "ACH/HDFC BANK LTD/1234", cadence: "MONTHLY", priceMinor: "64900" }]));
const other = (label: string, name: string) => isTracked({ ...netflix, label }, draft, [{ name, cadence: "MONTHLY", priceMinor: null }]);
checkTrue("a renamed commitment still matches", other("UPI/AUTOPAY/HDFC/BANK/NETFLIX", "Netflix"));
checkTrue("a shared generic word does not", !other("AUTOPAY SPOTIFY INDIA", "Netflix India autopay"));

section("quick search goes to pages only");
const items = SEARCH_GROUPS.flatMap((group) => group.items);
checkTrue("every sidebar page is there", NAV_ITEMS.every((item) => items.some((found) => found.href === item.href)));
check("no page twice", new Set(items.map((item) => item.href)).size, items.length);
for (const { href } of items) checkTrue(`${href} is a real page`, existsSync(`app/(root)${href}/page.tsx`));
const search = read("components/QuickSearch.tsx");
checkTrue("it only navigates", search.includes("router.push(href)") && !/actions"|fetch\(/.test(search));
const first = (query: string) => searchPages(query)[0]?.items[0].href;
checkDeep("everyday words find their page", ["imports", "credit card", "networth", "expenses", "realized", "policy"].map(first), ["/imports", "/cards", "/dashboard", "/transactions", "/investments/history", "/insurance"]);
checkDeep("the page you name comes first", ["loans", "insurance", "settings", "history", "budgets", "cards", "ppf", "sip"].map(first), ["/loans", "/insurance", "/settings", "/history", "/budgets", "/cards", "/deposits", "/investments/schedules"]);
check("nonsense finds nothing", items.filter((item) => searchRank(item.label, "zzq", item.keywords) > 0).length, 0);
checkTrue("it does not open over a form", search.includes("other === null"));

section("messages");
checkTrue("they sit below the header, so Hide amounts stays reachable", /offset=\{\{ top: 76 \}\}[\s\S]*mobileOffset=\{\{ top: 76 \}\}/.test(read("app/layout.tsx")));
const fix = read("app/(root)/accounts/[accountId]/mismatch-fix.tsx");
checkTrue("a balance fix has one message and one running Undo", (fix.match(/toast\.\w+\(/g) ?? []).length === (fix.match(/id: FIX_TOAST/g) ?? []).length && fix.includes("if (undoing) return"));

done();
