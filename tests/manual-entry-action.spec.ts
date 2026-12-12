import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { checkTrue, done, section } from "./harness";

section("manual entry action: validation, ownership and routing");
// Bundle the real action, replacing only the container and Next boundaries.
const { build } = createRequire(import.meta.url)("esbuild") as typeof import("esbuild");
await build({
  stdin: {
    resolveDir: process.cwd(), loader: "ts", contents: `
      import assert from "node:assert/strict";
      import { addManualEntryAction } from "./app/(root)/accounts/actions";
      import { todayInIST } from "@/core/time/today";
      const st = globalThis.__me;
      const A = "00000000-0000-4000-8000-000000000001", B = "00000000-0000-4000-8000-000000000002";
      const form = (f) => { const d = new FormData(); for (const [k, v] of Object.entries(f)) d.set(k, v); return d; };
      const base = { accountId: A, otherAccountId: B, kind: "out", amount: "250.50", postedOn: "2026-01-05", narration: "Groceries" };
      const run = (f) => addManualEntryAction(null, form({ ...base, ...f }));
      let r;
      r = await run({ amount: "abc" }); assert.equal(r.ok, false); assert.ok(r.fieldErrors?.amount);
      r = await run({ amount: "0" }); assert.equal(r.ok, false); assert.ok(r.fieldErrors?.amount);
      r = await run({ postedOn: "2026-02-30" }); assert.equal(r.ok, false);
      r = await run({ postedOn: "2999-01-01" }); assert.equal(r.ok, false); assert.ok(r.fieldErrors?.postedOn);
      r = await run({ narration: "" }); assert.equal(r.ok, false);
      r = await run({ otherAccountId: A }); assert.equal(r.ok, false); assert.ok(r.fieldErrors?.otherAccountId);
      r = await run({ kind: "steal" }); assert.equal(r.ok, false);
      assert.equal(st.calls.length, 0, "no writes on invalid input");
      st.owned = false; r = await run({}); assert.equal(r.ok, false); assert.equal(st.calls.length, 0);
      st.owned = true;
      st.system = true; r = await run({}); assert.equal(r.ok, false); assert.equal(st.calls.length, 0, "system account refused");
      st.system = false;
      const t = todayInIST();
      r = await run({ postedOn: t.plusDays(2).toISO() }); assert.equal(r.ok, false); assert.ok(r.fieldErrors?.postedOn);
      assert.equal(st.calls.length, 0, "today+2 refused without writes");
      r = await run({ postedOn: t.plusDays(1).toISO() }); assert.equal(r.ok, true, "today+1 allowed");
      st.fail = true; r = await run({}); assert.equal(r.ok, false); assert.equal(r.message, "ledger said no");
      st.fail = false; st.calls.length = 0;
      r = await run({ kind: "out" }); assert.equal(r.ok, true);
      r = await run({ kind: "in" }); assert.equal(r.ok, true);
      r = await run({ kind: "move" }); assert.equal(r.ok, true);
      assert.deepEqual(st.calls.map((c) => c.uc), ["recordSpend", "recordReceipt", "recordTransfer"]);
      const [spend, receipt, move] = st.calls.map((c) => c.input);
      assert.equal(spend.fromAccountId.value, A); assert.equal(spend.categoryAccountId.value, B);
      assert.equal(receipt.toAccountId.value, A); assert.equal(receipt.incomeAccountId.value, B);
      assert.equal(move.fromAccountId.value, A); assert.equal(move.toAccountId.value, B);
      assert.equal(spend.postedOn.toISO(), "2026-01-05"); assert.equal(spend.narration, "Groceries");
      assert.equal(spend.amount.toDecimalString(), "250.50"); assert.equal(spend.userId, "u1");
      console.log("manual entry: ALL ASSERTIONS PASS");
    `,
  },
  bundle: true, platform: "node", format: "esm", outfile: "tmp/manual-entry-action.mjs",
  alias: { "@": "./src" },
  plugins: [{ name: "action-boundaries", setup(builder) {
    builder.onResolve({ filter: /^@\/infra\/(container|statement-passwords)$/ }, (a) => ({ path: a.path, namespace: "qa" }));
    builder.onResolve({ filter: /^next\/(cache|navigation)$/ }, (a) => ({ path: a.path, namespace: "qa" }));
    builder.onLoad({ filter: /.*/, namespace: "qa" }, ({ path }) => ({ contents:
      path === "next/cache" ? "export const revalidatePath = () => {}; export const revalidateTag = () => {};"
      : path === "next/navigation" ? "export const redirect = () => { throw new Error('redirect'); };"
      : path.endsWith("statement-passwords") ? "export const saveStatementPassword = async () => {};"
      : `const st = globalThis.__me = { calls: [], owned: true, system: false, fail: false };
         const uc = (name) => ({ execute: async (input) => { st.calls.push({ uc: name, input });
           return st.fail ? { ok: false, error: { message: "ledger said no" } } : { ok: true, value: {} }; } });
         export const ensureSeeded = async () => {};
         export const currentUserId = async () => "u1";
         export const services = () => ({
           repositories: { accounts: { findById: async () => st.owned ? { isSystem: st.system } : null } },
           banking: { recordSpend: uc("recordSpend"), recordReceipt: uc("recordReceipt"), recordTransfer: uc("recordTransfer") },
         });` }));
  } }],
});
const output = execFileSync(process.execPath, ["tmp/manual-entry-action.mjs"], { encoding: "utf8" });
rmSync("tmp/manual-entry-action.mjs", { force: true });
checkTrue("validation refuses bad input without writes; each kind routes to the right use case", output.includes("ALL ASSERTIONS PASS"));
done();
