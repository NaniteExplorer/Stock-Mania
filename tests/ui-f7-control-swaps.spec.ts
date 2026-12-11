import { createElement as h } from "react";
import { renderToStaticMarkup as render } from "react-dom/server.browser";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Dropdown } from "../components/ui/dropdown";
import { Checkbox } from "../components/ui/checkbox";
import { SearchInput } from "../components/ui/search-input";
import { check, checkTrue, done, section } from "./harness";

// F.7a–F.7c: register IDs map to these folders (see _architecture/requirements/f7-abc-control-swaps.md).
const ROOTS = ["transactions", "budgets", "imports", "investments", "platforms", "deposits", "assets", "cards/[accountId]", "settings"]
  .map((d) => join("app", "(root)", d));
const files: string[] = [];
const walk = (dir: string) => { for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".tsx")) files.push(p); } };
ROOTS.forEach(walk);
const src = (rel: string) => readFileSync(join("app", "(root)", rel), "utf8");
const norm = (p: string) => p.replace(/\\/g, "/");

// Raw buttons kept on purpose: aria-pressed toggle groups (future SegmentedControl), multi-line listbox
// rows and a multi-line disclosure, none of which fit Button's single-line contract.
const RAW_BUTTON_EXCEPTIONS: Record<string, number> = {
  "investments/[instrumentId]/gold-profit-chart.tsx": 1,
  "investments/[instrumentId]/price-history-chart.tsx": 1,
  "investments/new/record-metal-form.tsx": 1,
  "investments/new/instrument-search.tsx": 1,
  "imports/[batchId]/review-table.tsx": 1,
};

section("F.7a — no NativeSelect at the register sites");
for (const f of files) {
  const text = readFileSync(f, "utf8");
  checkTrue(`${norm(f)} has no NativeSelect`, !/\bNativeSelect\b/.test(text));
}

section("F.7b — no raw button or checkbox at the register sites");
for (const f of files) {
  const text = readFileSync(f, "utf8");
  const key = norm(f).replace("app/(root)/", "");
  check(`${key} raw <button> count`, (text.match(/<button\b/g) ?? []).length, RAW_BUTTON_EXCEPTIONS[key] ?? 0);
  checkTrue(`${key} has no raw checkbox`, !/<input[^>]*type="checkbox"/.test(text));
}

section("F.7c — screens use the one SearchInput");
for (const f of ["transactions/page.tsx", "transactions/register-table.tsx", "imports/[batchId]/review-table.tsx", "investments/holdings/holdings-table.tsx"]) {
  const text = src(f);
  checkTrue(`${f} uses SearchInput`, text.includes("<SearchInput"));
  checkTrue(`${f} builds no own search icon/input pair`, !/<Search\b/.test(text) && !/type="search"/.test(text));
}
const search = render(h("form", null, h(SearchInput, { name: "q", defaultValue: "gold", "aria-label": "Search holdings" })));
checkTrue("SearchInput renders a named type=search input", /<input[^>]*name="q"/.test(search) && search.includes('type="search"') && search.includes('value="gold"'));
checkTrue("SearchInput leading icon is decorative", search.indexOf("<svg") > -1 && search.indexOf("<svg") < search.indexOf("<input") && search.includes('aria-hidden="true"'));

section("forms still submit their field names");
const dd = render(h("form", null, h(Dropdown, { name: "accountId", required: true, defaultValue: "b", placeholder: "Choose", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] })));
checkTrue("Dropdown posts through a named hidden native select", /<select[^>]*name="accountId"/.test(dd) && /<select[^>]*required/.test(dd));
checkTrue("Dropdown server markup carries the default selection", /<option value="b" selected/.test(dd));
const cb = render(h(Checkbox, { name: "carryover", label: "Carry over" }));
checkTrue("Checkbox posts a named checkbox input", /<input[^>]*name="carryover"/.test(cb) && cb.includes('type="checkbox"'));
const fields: Array<[string, string[]]> = [
  ["budgets/budget-form.tsx", ["accountId", "carryover"]],
  ["transactions/page.tsx", ["accountId", "kind", "q"]],
  ["imports/upload-form.tsx", ["accountId"]],
  ["imports/[batchId]/review-table.tsx", ["accountId", "kind", "matchType", "appliesTo"]],
  ["deposits/add-deposit-form.tsx", ["kind", "compounding", "accrualBasis", "payout", "npsTier"]],
  ["settings/tax-settings-form.tsx", ["regimeKey"]],
  ["platforms/add-platform-form.tsx", ["kind"]],
  ["cards/[accountId]/pay-card-form.tsx", ["fromAccountId", "lateFee", "annualFee"]],
  ["investments/holdings/holdings-table.tsx", ["q", "status"]],
];
for (const [f, names] of fields) {
  const text = src(f);
  for (const n of names) checkTrue(`${f} still names ${n}`, text.includes(`name="${n}"`));
}

done();
