/**
 * Batch J: metalPricing refuses an unreadable charge (batch D open risk), the F35
 * unleased-grams sell guard and its port adapter, and the F36 schedule-target filter.
 * Exact Money/Quantity only, no floats.
 */
import { check, checkTrue, done, section } from "./harness";
import { UserId } from "@/core/kernel";
import { Percentage, Quantity } from "@/core/numeric";
import { CalendarDate } from "@/core/time";
import { AccountId } from "@/domain/accounts";
import { InstrumentId } from "@/domain/instruments";
import { GoldLease, LeaseId, saleExceedsUnleased, type GoldLeaseProps, type GoldLeaseRepository } from "@/domain/leasing";
import { ActiveLeasedGrams } from "@/app/leasing.usecases";
import { metalPricing } from "../app/(root)/investments/new/metal-identity";
import {
  HOLDING_ACCOUNT_REFUSAL,
  isHoldingAccount,
  scheduleTargetAccounts,
} from "../app/(root)/investments/schedules/schedule-targets";

section("metalPricing: charges are read or refused, never silently 0");

const ok = metalPricing({ side: "BUY", grams: "0.4567", total: "3000.00", charges: ["87.38", "", "₹1,000.00"] });
checkTrue("well-formed charges accepted", ok.ok);
if (ok.ok) {
  check("consideration = total − charges, exact paise", ok.value.considerationMinor, 300000n - 8738n - 100000n);
  check("cash out is the receipt total", ok.value.signedMinor, -300000n);
}
for (const bad of ["12.345", "abc", "1.2.3", "-5"]) {
  const r = metalPricing({ side: "BUY", grams: "1", total: "100.00", charges: [bad] });
  check(`unreadable charge "${bad}" refused`, r.ok, false);
}
const sell = metalPricing({ side: "SELL", grams: "1", total: "100.00", charges: ["2.50"] });
check("SELL adds charges back", sell.ok ? sell.value.considerationMinor : null, 10250n);

section("F35: a sale cannot use leased grams");

const userId = UserId.from("user-j");
const instrumentId = InstrumentId.from("inst-gold");
let seq = 0;
const lease = (o: Partial<GoldLeaseProps> = {}) =>
  new GoldLease({
    id: LeaseId.from(`l-${(seq += 1)}`), userId, reference: `LEASE-000${seq}`, instrumentId,
    holdingAccountId: AccountId.create(), platform: "SafeGold", quantity: Quantity.fromString("6"),
    startOn: CalendarDate.parse("2026-01-01"), closesOn: CalendarDate.parse("2027-01-01"),
    annualRate: Percentage.of("4"), ...o,
  });
const held = Quantity.fromString("10");
const active = [lease()];
const over = saleExceedsUnleased(held, Quantity.fromString("10"), active);
check("selling 10g with 6g leased is refused", over?.available.toDecimalString(), Quantity.fromString("4").toDecimalString());
check("selling exactly the 4g unleased is allowed", saleExceedsUnleased(held, Quantity.fromString("4"), active), null);
check("4.00000001g is refused", saleExceedsUnleased(held, Quantity.fromString("4.00000001"), active) !== null, true);
check("ended leases do not block", saleExceedsUnleased(held, Quantity.fromString("10"), [lease({ status: "MATURED" })]), null);

const repo = {
  list: async (_u: UserId, opts?: { instrumentId?: InstrumentId; status?: string }) =>
    [lease({ quantity: Quantity.fromString("1.2345") }), lease({ quantity: Quantity.fromString("0.0001") })].filter(
      (l) => !opts?.status || l.status === opts.status,
    ),
} as unknown as GoldLeaseRepository;
const leased = await new ActiveLeasedGrams(repo).leasedGrams(userId, instrumentId);
check("port sums ACTIVE leases exactly", leased.toDecimalString(), Quantity.fromString("1.2346").toDecimalString());

section("F36: holding accounts are not schedule targets");

const holdings = new Set(["acc-fund"]);
const targets = scheduleTargetAccounts(
  [
    { id: "acc-bank", name: "Bank", isSystem: false, typeName: "ASSET" },
    { id: "acc-fund", name: "Fund holding", isSystem: false, typeName: "ASSET" },
    { id: "acc-sys", name: "System", isSystem: true, typeName: "ASSET" },
    { id: "acc-card", name: "Card", isSystem: false, typeName: "LIABILITY" },
  ],
  holdings,
);
check("only the bank account is offered", targets.map((t) => t.id).join(","), "acc-bank");
check("holding account detected", isHoldingAccount("acc-fund", holdings), true);
check("bank account is not a holding", isHoldingAccount("acc-bank", holdings), false);
checkTrue("refusal says why", HOLDING_ACCOUNT_REFUSAL.includes("no units"));

done();
