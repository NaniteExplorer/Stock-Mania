import { formatMonth } from "../src/ui/month-picker";
let failures = 0;
const check = (name: string, actual: unknown, expected: unknown) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${JSON.stringify(actual)}`);
};
check("formats a month", formatMonth("2026-12"), "Dec 2026");
check("January", formatMonth("2025-01"), "Jan 2025");
check("empty stays empty", formatMonth(""), "");
check("month 13 refused", formatMonth("2026-13"), "");
check("month 00 refused", formatMonth("2026-00"), "");
check("full date refused", formatMonth("2026-12-01"), "");
if (failures > 0) { console.log(`\n${failures} FAILURE(S)`); process.exit(1); }
