import { check, done, section } from "./harness";
import { CalendarDate } from "@/core/time";
import { creditHealth, lateSignal, enquiryDisplay, scoreSignal, utilisationSignal, type CardPosition } from "@/domain/scoring/credit-health";

const D = CalendarDate.parse;
const today = D("2026-12-23");
const card = (over: Partial<CardPosition> = {}): CardPosition => ({ accountId: "a", name: "Card A", currency: "INR", balanceMinor: 0n, limitMinor: 100_000_00n, ...over });
const val = (s: { state: string; value?: number }) => (s.state === "measured" ? Number(s.value!.toFixed(6)) : s.state);

section("score");
check("none recorded is unknown", scoreSignal([], today).state, "unknown");
check("750 scores 1", val(scoreSignal([{ bureau: "CIBIL", score: 750, asOf: D("2026-12-01"), sourceNote: "app" }], today)), 1);
check("900 is capped at 1", val(scoreSignal([{ bureau: "CIBIL", score: 900, asOf: D("2026-12-01"), sourceNote: "app" }], today)), 1);
check("525 scores 0.5", val(scoreSignal([{ bureau: "EXPERIAN", score: 525, asOf: D("2026-12-01"), sourceNote: "app" }], today)), 0.5);
check("300 scores 0", val(scoreSignal([{ bureau: "CRIF", score: 300, asOf: D("2026-12-01"), sourceNote: "app" }], today)), 0);
check("latest wins, never averaged", val(scoreSignal([
  { bureau: "CIBIL", score: 300, asOf: D("2026-10-01"), sourceNote: "x" },
  { bureau: "EQUIFAX", score: 750, asOf: D("2026-12-01"), sourceNote: "y" },
], today)), 1);
const stale = scoreSignal([{ bureau: "CIBIL", score: 750, asOf: D("2026-06-01"), sourceNote: "app" }], today);
check("stale score is provisional (Q1)", stale.state === "measured" && !!stale.provisional, true);
const fresh = scoreSignal([{ bureau: "CIBIL", score: 760, asOf: D("2026-12-01"), sourceNote: "bank app" }], today);
check("detail names bureau, date and source", fresh.state === "measured" && /CIBIL 760.*2026-12-01.*bank app/.test(fresh.detail), true);
check("out of range refused", scoreSignal([{ bureau: "CIBIL", score: 950, asOf: D("2026-12-01"), sourceNote: "x" }], today).state, "refused");

section("utilisation");
check("no card is unknown", utilisationSignal([]).state, "unknown");
check("30% scores 1", val(utilisationSignal([card({ balanceMinor: 30_000_00n })])), 1);
check("60% scores 0.5", val(utilisationSignal([card({ balanceMinor: 60_000_00n })])), 0.5);
check("aggregate across cards", val(utilisationSignal([card({ balanceMinor: 90_000_00n }), card({ accountId: "b", name: "B", balanceMinor: 0n })])), Number((0.3 / 0.45).toFixed(6)));
check("credit balance floors at 0", val(utilisationSignal([card({ balanceMinor: -50_000_00n }), card({ accountId: "b", balanceMinor: 60_000_00n })])), 1);
const noLimit = utilisationSignal([card(), card({ accountId: "b", name: "Card B", limitMinor: null })]);
check("missing limit unknown, naming the card", noLimit.state === "unknown" && noLimit.reason.includes("Card B"), true);
check("zero limit unknown", utilisationSignal([card({ limitMinor: 0n })]).state, "unknown");
check("non-INR refused", utilisationSignal([card({ currency: "USD" })]).state, "refused");

section("lateSignal (kept, never in the mean)");
check("any late → 0", val(lateSignal([{ kind: "LATE_PAYMENT", occurredOn: D("2026-05-01") }], [], today)), 0);
check("none, no statement → unknown", lateSignal([], [], today).state, "unknown");
check("none + fresh statement → 1", val(lateSignal([], [{ kind: "LATE_PAYMENT", attestedOn: D("2026-11-01"), windowMonths: 12 }], today)), 1);
check("stale statement → unknown", lateSignal([], [{ kind: "LATE_PAYMENT", attestedOn: D("2026-01-01"), windowMonths: 12 }], today).state, "unknown");
check("outside 12 months ignored", lateSignal([{ kind: "LATE_PAYMENT", occurredOn: D("2025-10-01") }], [], today).state, "unknown");

section("enquiries are display-only");
check("unknown without statement", enquiryDisplay([], [], today).state, "unknown");
const e = enquiryDisplay([{ kind: "HARD_ENQUIRY", occurredOn: D("2026-09-01") }], [], today);
check("counted", e.state === "counted" ? e.count : null, 1);

section("late payments are display-only (Q7 = b)");
const shown = creditHealth({ today, snapshots: [], cards: [], events: [{ kind: "LATE_PAYMENT", occurredOn: D("2026-05-01") }], attestations: [] });
check("late payments are counted for display", shown.lateDisplay.state === "counted" ? shown.lateDisplay.count : null, 1);

section("the indicator value");
check("all unknown → unknown", creditHealth({ today, snapshots: [], cards: [], events: [], attestations: [] }).measurement.state, "unknown");
const both = creditHealth({ today, snapshots: [{ bureau: "CIBIL", score: 525, asOf: D("2026-12-01"), sourceNote: "x" }], cards: [card({ balanceMinor: 30_000_00n })], events: [], attestations: [] });
check("mean of scored signals", both.measurement.state === "measured" ? Number(both.measurement.value.toFixed(6)) : null, 0.75);
const lateOnly = creditHealth({ today, snapshots: [], cards: [], events: [{ kind: "LATE_PAYMENT", occurredOn: D("2026-05-01") }], attestations: [] });
check("late payments never enter the mean (Q7 pending)", lateOnly.measurement.state, "unknown");
const withLate = creditHealth({ today, snapshots: [{ bureau: "CIBIL", score: 750, asOf: D("2026-12-01"), sourceNote: "x" }], cards: [], events: [{ kind: "LATE_PAYMENT", occurredOn: D("2026-05-01") }], attestations: [] });
check("a late payment does not lower the value", withLate.measurement.state === "measured" ? withLate.measurement.value : null, 1);
const staleIn = creditHealth({ today, snapshots: [{ bureau: "CIBIL", score: 750, asOf: D("2026-01-01"), sourceNote: "x" }], cards: [], events: [], attestations: [] });
check("stale score makes the value provisional", staleIn.measurement.state === "measured" && !!staleIn.measurement.provisional, true);

done();
