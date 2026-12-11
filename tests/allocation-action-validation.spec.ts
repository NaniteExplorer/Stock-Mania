/**
 * ALLOC-002: the target-allocation server action refuses a total other than
 * exactly 100%, any share over 100, and any negative or non-numeric share before
 * anything reaches the store. The action imports server-only modules, so the
 * check it runs (`checkAllocation`) is tested directly, and the action is
 * source-checked to run it before the store.
 */
import { readFileSync } from "node:fs";
import { checkAllocation } from "../app/(root)/settings/allocation/allocation-model";
import { check, checkDeep, checkTrue, done, section } from "./harness";

const entries = (shares: Record<string, string>) => Object.entries(shares).map(([id, share]) => ({ id, share }));
const refusal = (shares: Record<string, string>) => {
  const result = checkAllocation(entries(shares));
  return result.ok ? null : result;
};

section("ALLOC-002 server validation");
checkTrue("a total under 100 is refused, naming the total", refusal({ a: "60", b: "39.5" })?.message.includes("They add up to 99.5%") ?? false);
checkTrue("a total over 100 is refused", refusal({ a: "60", b: "50" })?.message.includes("exactly 100%") ?? false);
check("a single share over 100 is refused on its field", refusal({ a: "150" })?.fieldErrors?.["share:a"]?.[0], "A share cannot be more than 100%.");
check("a negative share is refused even when the sum is 100", refusal({ a: "150", b: "-50" })?.fieldErrors?.["share:b"]?.length, 1);
checkTrue("a non-numeric share is refused", refusal({ a: "ten", b: "90" })?.fieldErrors?.["share:a"] !== undefined);
checkTrue("no target at all is refused", refusal({ a: "", b: "0" })?.message.includes("at least one") ?? false);
{
  const accepted = checkAllocation(entries({ a: "33.333333", b: "33.333333", c: "33.333334", d: "" }));
  checkTrue("an exact 100% is accepted", accepted.ok);
  checkDeep("…submitting only the non-blank shares", accepted.ok ? accepted.sleeves.map((s) => s.id) : [], ["a", "b", "c"]);
}

section("the action runs the check before the store");
{
  const source = readFileSync("app/(root)/settings/allocation/actions.ts", "utf8");
  const body = source.slice(source.indexOf("export async function recordAllocationAction"), source.indexOf("export async function removeAllocationAction"));
  checkTrue("recordAllocationAction calls checkAllocation", body.includes("checkAllocation("));
  checkTrue("…and returns its refusal before services()", body.indexOf("if (!checked.ok) return fail(") > -1 && body.indexOf("if (!checked.ok) return fail(") < body.indexOf("services()"));
}

done();
