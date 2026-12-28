/**
 * DrizzleHorizonWriter ACID hardening (dashboard-worth-disclosure-redesign plan step 4):
 * compare-and-set, idempotent replay, ownership, real audit `before`, no-op guard, rollback.
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { and, eq, isNull } from "drizzle-orm";
import * as schema from "@/infra/db/schema";
import { auditEvents, holdingHorizons, instruments, ledgerAccounts, users } from "@/infra/db/schema";
import { FixedClock, UserId, newUuid } from "@/core/kernel";
import { newRequestContext } from "@/infra/unit-of-work";
import { DrizzleHorizonStateReader, DrizzleHorizonWriter } from "@/infra/investment-plans";
import { NotOwnedError, SetHorizon, StaleHorizonError } from "@/app/investment-plans.usecases";
import { check, checkTrue, done, section } from "./harness";

async function main() {
  const file = `./tmp/horizon-writer-acid-${newUuid()}.db`;
  const client = createClient({ url: `file:${file}` });
  const db = drizzle(client, { schema });
  try {
    for (const f of readdirSync("./src/infra/db/migrations").filter((x) => x.endsWith(".sql")).sort()) {
      for (const statement of readFileSync(`./src/infra/db/migrations/${f}`, "utf8").split("--> statement-breakpoint")) {
        if (statement.trim()) await client.execute(statement.trim());
      }
    }
    const now = new Date("2026-12-28T10:00:00Z");
    await db.insert(users).values(["h-owner", "h-other"].map((id) => ({ id, name: id, email: `${id}@example.test`, createdAt: now, updatedAt: now })));
    await db.insert(ledgerAccounts).values([
      { id: "acc", userId: "h-owner", code: "Assets:Bank", name: "Bank", type: "ASSET", subtype: "BANK", updatedAt: now },
      { id: "loan", userId: "h-owner", code: "Liabilities:Loan", name: "Loan", type: "LIABILITY", subtype: "LOAN", updatedAt: now },
      { id: "foreign", userId: "h-other", code: "Assets:Other", name: "Other", type: "ASSET", subtype: "BANK", updatedAt: now },
      { id: "broker", userId: "h-owner", code: "Assets:Broker", name: "Broker", type: "ASSET", subtype: "BROKERAGE", updatedAt: now },
      { id: "broker2", userId: "h-other", code: "Assets:Broker2", name: "Broker2", type: "ASSET", subtype: "BROKERAGE", updatedAt: now },
    ]);
    await db.insert(instruments).values([
      { id: "ins", userId: "h-owner", symbol: "ABC", name: "ABC", kind: "STOCK", taxAssetClass: "LISTED_EQUITY", assetAccountId: "broker" },
      { id: "ins-foreign", userId: "h-other", symbol: "XYZ", name: "XYZ", kind: "STOCK", taxAssetClass: "LISTED_EQUITY", assetAccountId: "broker2" },
    ] as never);

    const owner = UserId.from("h-owner");
    const writer = (requestId = newUuid()) => new DrizzleHorizonWriter(db, newRequestContext("h-owner", new FixedClock(now), { requestId }));
    const states = new DrizzleHorizonStateReader(db);
    const audits = (entityId: string) => db.select().from(auditEvents).where(eq(auditEvents.entityId, entityId));

    section("account: real before value, version moves even on a frozen clock");
    const s0 = await states.state(owner, "ACCOUNT", "acc");
    if (typeof s0 === "string") throw new Error("seed state");
    check("initial stored horizon is null", s0.horizon, null);
    const w1 = await writer().setAccountHorizon(owner, "acc", "MID", { expected: s0 });
    check("first write", w1.kind, "WRITTEN");
    const [a1] = await audits("acc");
    check("audit before is the real previous value", a1?.beforeJson, JSON.stringify({ horizon: null }));
    const s1 = await states.state(owner, "ACCOUNT", "acc");
    checkTrue("version changed", typeof s1 !== "string" && s1.version !== s0.version);

    section("no-op: unchanged writes nothing");
    const n = await writer().setAccountHorizon(owner, "acc", "MID");
    check("unchanged", n.kind, "UNCHANGED");
    check("still one audit row", (await audits("acc")).length, 1);

    section("concurrent confirms on the same preview: exactly one succeeds");
    if (typeof s1 === "string") throw new Error("state");
    const both = await Promise.all([
      writer().setAccountHorizon(owner, "acc", "LONG", { expected: s1 }),
      writer().setAccountHorizon(owner, "acc", "SHORT", { expected: s1 }),
    ]);
    check("one WRITTEN", both.filter((o) => o.kind === "WRITTEN").length, 1);
    check("one STALE", both.filter((o) => o.kind === "STALE").length, 1);
    check("audit rows = 2", (await audits("acc")).length, 2);

    section("idempotent replay: one audit row per key");
    const key = newUuid();
    const r1 = await writer().setHoldingHorizon(owner, "ins", "LONG", { idempotencyKey: key });
    const r2 = await writer().setHoldingHorizon(owner, "ins", "LONG", { idempotencyKey: key });
    check("first written", r1.kind, "WRITTEN");
    check("second replayed", r2.kind, "REPLAYED");
    check("one audit row", (await audits("ins")).length, 1);
    const concurrentKey = newUuid();
    const pair = await Promise.all([
      writer().setHoldingHorizon(owner, "ins", "SHORT", { idempotencyKey: concurrentKey }),
      writer().setHoldingHorizon(owner, "ins", "SHORT", { idempotencyKey: concurrentKey }),
    ]);
    check("concurrent same key: one WRITTEN", pair.filter((o) => o.kind === "WRITTEN").length, 1);
    check("concurrent same key: two audit rows total", (await audits("ins")).length, 2);
    const live = await db.select().from(holdingHorizons).where(and(eq(holdingHorizons.instrumentId, "ins"), isNull(holdingHorizons.deletedAt)));
    check("exactly one live holding row", live.length, 1);

    section("holding compare-and-set on the live override id");
    const stale = await writer().setHoldingHorizon(owner, "ins", "MID", { expected: { horizon: "LONG", version: "none" } });
    check("stale expected → STALE", stale.kind, "STALE");

    section("ownership and existence");
    check("foreign instrument", (await writer().setHoldingHorizon(owner, "ins-foreign", "LONG")).kind, "NOT_OWNED");
    check("foreign account", (await writer().setAccountHorizon(owner, "foreign", "LONG")).kind, "NOT_OWNED");
    check("missing account", (await writer().setAccountHorizon(owner, "nope", "LONG")).kind, "NOT_FOUND");
    check("no foreign holding row inserted", (await db.select().from(holdingHorizons).where(eq(holdingHorizons.instrumentId, "ins-foreign"))).length, 0);

    section("use case maps outcomes to typed errors");
    const useCase = new SetHorizon(writer());
    const notOwned = await useCase.execute({ userId: owner, kind: "HOLDING", id: "ins-foreign", horizon: "LONG" });
    checkTrue("NotOwnedError", !notOwned.ok && notOwned.error instanceof NotOwnedError);
    const staleUc = await useCase.execute({ userId: owner, kind: "ACCOUNT", id: "acc", horizon: "MID", expected: s0 });
    checkTrue("StaleHorizonError", !staleUc.ok && staleUc.error instanceof StaleHorizonError);

    section("a thrown audit insert rolls the horizon change back");
    const beforeFail = await states.state(owner, "ACCOUNT", "loan");
    await client.execute("CREATE TRIGGER fail_audit BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT, 'injected audit failure'); END");
    let failed = false;
    try { await writer().setAccountHorizon(owner, "loan", "LONG"); } catch { failed = true; }
    await client.execute("DROP TRIGGER fail_audit");
    checkTrue("write threw", failed);
    const afterFail = await states.state(owner, "ACCOUNT", "loan");
    check("state unchanged", JSON.stringify(afterFail), JSON.stringify(beforeFail));
  } finally {
    client.close();
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      try { rmSync(file + suffix); } catch { /* absent */ }
    }
  }
  done();
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
