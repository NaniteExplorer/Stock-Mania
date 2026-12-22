"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ValidationError } from "@/core/kernel";
import { Money } from "@/core/money";
import { Percentage, Quantity, Rate, UnitPrice } from "@/core/numeric";
import type { SchemeDraft } from "@/domain/scheme-contribution";
import { addContributionSchema, backfillSchema, officialRateSchema, removeOfficialRateSchema, removeContributionSchema, schemeInterestSchema, sipSchema, skipSipSchema, type SchemeRowInput } from "./scheme-schema";
import { CalendarDate } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import { AccountId } from "@/domain/accounts";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { parseDepositForm, parseAddFormSip, SIP_FIELD_PREFIX } from "./deposit-schema";
import { parseNpsPlanForm } from "./nps-plan-schema";
import { rupee } from "@/core/format";
import { isRealIsoDate } from "./lifecycle-schema";
import { closeEarlySchema, editDepositSchema, instalmentSchema, markMaturedSchema, parseWith, payInstalmentSchema, renewSchema } from "./lifecycle-schema";

const openingSchema = z.object({
  openingBalance: z.string().trim().optional().transform((v) => (v ? v.replace(/[₹,\s]/g, "") : "")).refine((v) => v === "" || /^\d+(\.\d{1,2})?$/.test(v)),
  openingBalanceOn: z.string().optional().transform((v) => (v && isRealIsoDate(v) ? v : "")),
});

const idempotencySchema = z.string().uuid().optional();

export interface DepositActionState {
  ok: boolean;
  message: string;
  /** Saved, but a follow-up step (e.g. the Wallet link) failed; shown as an alert. */
  warning?: boolean;
  fieldErrors?: Record<string, string[]>;
}

/**
 * Opens a deposit.
 *
 * `fundedFromAccountId` is the field worth reading twice. Supplied, the money moves
 * out of a tracked account and net worth is unchanged — which is what saving does.
 * Left blank, an opening balance is booked against equity instead, which is right
 * for a deposit that predates the app. Guessing between the two would either
 * invent money or lose it.
 */
export async function openDepositAction(
  _previous: DepositActionState | null,
  formData: FormData,
): Promise<DepositActionState> {
  const parsed = parseDepositForm(Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };

  const input = parsed.value;
  const isScheme = input.kind === "PPF" || input.kind === "EPF" || input.kind === "NPS";
  // Slice 3b: the optional SIP, parsed by the same zod schema as the SIP sheet.
  const sipParsed = isScheme ? parseAddFormSip(Object.fromEntries(formData)) : { ok: true as const, value: null };
  if (!sipParsed.ok) return { ok: false, message: sipParsed.message, fieldErrors: sipParsed.fieldErrors };
  const sipInput = sipParsed.value;
  // DUI.5: a Wallet-synced scheme counts only synced payments; an Auto/Manual SIP beside it would double count.
  if (input.schemeWalletSync && sipInput && sipInput.mode !== "WALLET") {
    return { ok: false, message: "Payments sync from Wallet, so the SIP must count Wallet payments only.", fieldErrors: { sip_mode: ["Choose Wallet, or turn off Sync from Wallet."] } };
  }
  const opening = openingSchema.safeParse(Object.fromEntries(formData));
  if (!opening.success) return { ok: false, message: "Enter the balance like 150000 or 150000.50.", fieldErrors: { openingBalance: ["Enter an amount like 150000"] } };
  const openingBalance = isScheme && opening.data.openingBalance
    ? { amount: Money.fromRupees(opening.data.openingBalance), on: CalendarDate.parse(opening.data.openingBalanceOn || todayInIST().toISO()) }
    : undefined;
  const m = (v: string) => (v ? Money.fromRupees(v) : undefined);
  // Slice 3c: one key per filled-in form, so a double submit saves one deposit.
  const key = idempotencySchema.safeParse(formData.get("idempotencyKey") ?? undefined);
  if (!key.success) return { ok: false, message: "This form is out of date. Reload the page and try again." };

  const userId = await currentUserId();
  await ensureSeeded(userId);

  // One atomic save for PPF/EPF/NPS: the deposit, its SIP and its opening balance
  // commit together, or nothing is created.
  const result = await services().lending.openDeposit.execute({
    userId,
    name: input.name,
    kind: input.kind,
    institution: input.institution,
    openedOn: CalendarDate.parse(input.openedOn),
    principal: input.principal ? Money.fromRupees(input.principal) : undefined,
    instalment: input.instalment ? Money.fromRupees(input.instalment) : undefined,
    months: input.months,
    maturesOn: input.maturesOn ? CalendarDate.parse(input.maturesOn) : undefined,
    rate: input.rate ? Rate.annual(input.rate) : undefined,
    accrualBasis: input.accrualBasis,
    compounding: input.compounding,
    payout: input.payout,
    prematurePenalty: input.prematurePenalty ? Percentage.of(input.prematurePenalty) : undefined,
    npsTier: input.npsTier,
    fundedFromAccountId: input.fundedFromAccountId
      ? AccountId.from(input.fundedFromAccountId)
      : undefined,
    autoDebit: input.autoDebit,
    openingBalance,
    idempotencyKey: key.data,
    sip: sipInput
      ? {
          from: CalendarDate.parse(sipInput.from),
          day: Number(sipInput.from.slice(8, 10)),
          amount: m(sipInput.amount) ?? Money.zero(),
          employee: m(sipInput.employee),
          employer: m(sipInput.employer),
          voluntary: m(sipInput.voluntary),
          fromAccountId: sipInput.fromAccountId ? AccountId.from(sipInput.fromAccountId) : null,
          npsScheme: sipInput.npsScheme ?? null,
          mode: sipInput.mode ?? "AUTO",
          frequency: sipInput.frequency,
        }
      : undefined,
  });

  if (!result.ok) {
    const raw = result.error instanceof ValidationError ? { ...result.error.fieldErrors } : undefined;
    // SIP rule errors come back keyed by the SIP sheet's names; point them at this form's SIP fields.
    const sipKeys = new Set(["amount", "employee", "employer", "voluntary", "from", "day", "mode", "frequency", "fromAccountId"]);
    const fieldErrors = raw && sipInput
      ? Object.fromEntries(Object.entries(raw).map(([key, value]) => [sipKeys.has(key) ? `${SIP_FIELD_PREFIX}${key === "day" ? "from" : key}` : key, value]))
      : raw;
    return { ok: false, message: result.error.message, fieldErrors };
  }

  revalidatePath("/deposits");
  revalidatePath("/accounts");
  revalidatePath("/dashboard");
  const openingNote = openingBalance ? ` Opening balance ${rupee(openingBalance.amount)} recorded.` : "";
  const sipNote = sipInput
    ? sipInput.mode === "MANUAL"
      ? ` SIP set from ${sipInput.from} (Manual): nothing is assumed — record each payment with Add entry.`
      : sipInput.mode === "WALLET"
      ? ` SIP set from ${sipInput.from} (Wallet): only payments synced from your linked Wallet account count. Link one in Settings → Wallet sync.`
      : ` SIP set from ${sipInput.from} (Auto): due dates up to today count as paid.`
    : "";
  const added = `${input.name} added as ${result.value.code}.${openingNote}`;
  // Phase 2: a Wallet-mode SIP may name the Wallet account that feeds it; link it now.
  // A failed link never undoes the deposit: it is reported and can be redone in Settings.
  const rdWallet = input.kind === "RECURRING_DEPOSIT" && input.rdPaymentMode === "WALLET";
  const walletAccountId = sipInput?.mode === "WALLET" || rdWallet || input.schemeWalletSync ? input.walletAccountId : undefined;
  if (walletAccountId) {
    const walletName = await walletAccountName(userId, walletAccountId);
    const linked = await services().wallet.setMapping
      .execute({ userId, walletAccountId, koshAccountId: result.value.accountId.value })
      .catch(() => null);
    if (linked?.ok) {
      revalidatePath("/settings");
      return { ok: true, message: `${added}${sipInput ? ` SIP set from ${sipInput.from} (Wallet).` : ""} Deposit added and linked to Wallet ${walletName}. Run a sync to pull its payments.` };
    }
    const reason = (linked ? linked.error.message : "the server could not save the link").replace(/\.\s*$/, "");
    return { ok: true, warning: true, message: `${added} Deposit added, but linking ${walletName} failed: ${reason}. Link it in Settings → Wallet sync.` };
  }
  const rdNote = rdWallet ? " Payments (Wallet): only instalments synced from a linked Wallet account count. Link one in Settings → Wallet sync." : "";
  // DUI.5 QA: the box was ticked but no account was picked — say so rather than nothing.
  const schemeNote = input.schemeWalletSync ? " Sync from Wallet is on, but no Wallet account was picked: link one in Settings → Wallet sync." : "";
  return { ok: true, message: `${added}${sipNote}${rdNote}${schemeNote}` };
}

/** The Wallet account's display name for a message; falls back to "account". */
async function walletAccountName(userId: Awaited<ReturnType<typeof currentUserId>>, walletAccountId: string): Promise<string> {
  try {
    const data = await services().wallet.view.execute({ userId });
    return data.accounts.find((a) => a.walletAccountId === walletAccountId)?.name ?? "account";
  } catch {
    return "account";
  }
}

/** Books the interest a deposit has earned but the journal has not recorded. */
export async function bookAccruedInterestAction(formData: FormData): Promise<void> {
  const accountId = z.string().uuid().parse(formData.get("accountId"));
  const userId = await currentUserId();
  await services().lending.bookAccruedInterest.execute({
    userId,
    accountId: AccountId.from(accountId),
    asOf: todayInIST(),
  });
  revalidatePath("/deposits");
  revalidatePath("/transactions");
  revalidatePath("/dashboard");
}

/* ═══ Lifecycle (slice 2) ═════════════════════════════════════════════ */

function lifecycleResult(
  result: { ok: true; value: { replayed: boolean; proceeds: Money | null } } | { ok: false; error: Error },
  done: string,
): DepositActionState {
  if (!result.ok) {
    const fieldErrors = result.error instanceof ValidationError ? { ...result.error.fieldErrors } : undefined;
    return { ok: false, message: result.error.message, fieldErrors };
  }
  revalidatePath("/deposits");
  revalidatePath("/accounts");
  revalidatePath("/transactions");
  revalidatePath("/dashboard");
  const amount = result.value.proceeds ? ` ${rupee(result.value.proceeds)}` : "";
  return { ok: true, message: result.value.replayed ? "Already recorded — nothing new was booked." : `${done}${amount}.` };
}

/** Closes a PPF early (after five complete FYs, interest at 1% less); books proceeds. */
export async function closePpfEarlyAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = parseWith(closeEarlySchema, Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  const userId = await currentUserId();
  const v = parsed.value;
  const result = await services().lending.closePpfEarly.execute({
    userId,
    accountId: AccountId.from(v.accountId),
    closedOn: CalendarDate.parse(v.closedOn),
    destinationAccountId: AccountId.from(v.destinationAccountId),
  });
  return lifecycleResult(result, "PPF closed. Proceeds booked:");
}

/** Breaks an FD/RD before maturity; books proceeds to the chosen account. */
export async function closeDepositEarlyAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = parseWith(closeEarlySchema, Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  const userId = await currentUserId();
  const v = parsed.value;
  const result = await services().lending.closeDepositEarly.execute({
    userId,
    accountId: AccountId.from(v.accountId),
    closedOn: CalendarDate.parse(v.closedOn),
    destinationAccountId: AccountId.from(v.destinationAccountId),
    heldPeriodRate: v.heldPeriodRate ? Rate.annual(v.heldPeriodRate) : undefined,
    penalty: v.penalty ? Percentage.of(v.penalty) : undefined,
  });
  return lifecycleResult(result, "Closed. Proceeds booked:");
}

/** Books the maturity value out to an account. */
export async function markDepositMaturedAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = parseWith(markMaturedSchema, Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  const userId = await currentUserId();
  const v = parsed.value;
  const result = await services().lending.markDepositMatured.execute({
    userId,
    accountId: AccountId.from(v.accountId),
    destinationAccountId: AccountId.from(v.destinationAccountId),
    maturedOn: v.maturedOn ? CalendarDate.parse(v.maturedOn) : undefined,
  });
  return lifecycleResult(result, "Matured. Booked:");
}

/** Renews a matured FD into a new one. */
export async function renewDepositAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = parseWith(renewSchema, Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  const userId = await currentUserId();
  const v = parsed.value;
  const result = await services().lending.renewDeposit.execute({
    userId,
    accountId: AccountId.from(v.accountId),
    rollover: v.rollover,
    interestAccountId: v.interestAccountId ? AccountId.from(v.interestAccountId) : undefined,
    rate: Rate.annual(v.rate),
    newMaturesOn: CalendarDate.parse(v.newMaturesOn),
    name: v.name,
  });
  return lifecycleResult(result, "Renewed. Maturity value");
}

/** Pays one RD instalment from an account. */
export async function payRdInstalmentAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = parseWith(payInstalmentSchema, Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  const userId = await currentUserId();
  const v = parsed.value;
  const result = await services().lending.payRdInstalment.execute({
    userId,
    accountId: AccountId.from(v.accountId),
    instalmentNo: v.instalmentNo,
    fromAccountId: AccountId.from(v.fromAccountId),
    paidOn: v.paidOn ? CalendarDate.parse(v.paidOn) : undefined,
  });
  return lifecycleResult(result, `Instalment ${v.instalmentNo} paid:`);
}

/** Marks an RD instalment as missed. Moves no money. */
export async function markRdInstalmentMissedAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = parseWith(instalmentSchema, Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  const userId = await currentUserId();
  const v = parsed.value;
  const result = await services().lending.markRdInstalmentMissed.execute({
    userId,
    accountId: AccountId.from(v.accountId),
    instalmentNo: v.instalmentNo,
  });
  return lifecycleResult(result, `Instalment ${v.instalmentNo} marked missed`);
}

/* ═══ Slice 2b: delete a deposit, pay several overdue instalments ═════ */

const deleteSchema = z.object({ accountId: z.string().uuid(), confirmName: z.string().max(200) });

/**
 * Deletes a deposit through the account delete (same guards: ownership, typed
 * name, refusal when it has hand entries, trades or transfers). The store
 * tombstones the deposit's terms, contributions, holdings, rates and events with it.
 */
export async function deleteDepositAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = deleteSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Unknown deposit." };
  const userId = await currentUserId();
  const result = await services().accountReset.deleteAccount.execute({
    userId,
    accountId: AccountId.from(parsed.data.accountId),
    confirmName: parsed.data.confirmName,
  });
  if (!result.ok) return { ok: false, message: result.error.message };
  revalidatePath("/deposits");
  revalidatePath("/accounts");
  revalidatePath("/transactions");
  revalidatePath("/dashboard");
  return { ok: true, message: `${result.value.name} deleted.` };
}

const multiPaySchema = z.object({ accountId: z.string().uuid(), fromAccountId: z.string().uuid() });
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Records several overdue RD instalments, each with its own date. Fields:
 * `instalment` (repeated, the ticked numbers) and `paidOn_<n>`. Instalments are
 * posted oldest first, one batch each; it stops at the first refusal.
 */
export async function payRdInstalmentsAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = multiPaySchema.safeParse({ accountId: formData.get("accountId"), fromAccountId: formData.get("fromAccountId") });
  if (!parsed.success) return { ok: false, message: "Choose the account the instalments were paid from.", fieldErrors: { fromAccountId: ["Required"] } };
  const numbers = [...new Set(formData.getAll("instalment").map((v) => Number(v)))].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  if (numbers.length === 0) return { ok: false, message: "Tick at least one instalment." };
  if (numbers.length > 120) return { ok: false, message: "Too many instalments at once." };
  const instalments: { instalmentNo: number; paidOn?: CalendarDate }[] = [];
  for (const n of numbers) {
    const raw = String(formData.get(`paidOn_${n}`) ?? "").trim();
    let paidOn: CalendarDate | undefined;
    try {
      if (raw && !ISO.test(raw)) throw new Error("bad");
      paidOn = raw ? CalendarDate.parse(raw) : undefined;
    } catch {
      return { ok: false, message: `Instalment ${n}: enter a valid date.`, fieldErrors: { [`paidOn_${n}`]: ["Invalid date"] } };
    }
    instalments.push({ instalmentNo: n, paidOn });
  }
  const userId = await currentUserId();
  // One atomic batch: all of them are recorded, or none is.
  const result = await services().lending.payRdInstalments.execute({
    userId,
    accountId: AccountId.from(parsed.data.accountId),
    fromAccountId: AccountId.from(parsed.data.fromAccountId),
    instalments,
  });
  if (!result.ok) return { ok: false, message: result.error.message };
  const { paid, skipped } = result.value;
  revalidatePath("/deposits");
  revalidatePath("/accounts");
  revalidatePath("/transactions");
  revalidatePath("/dashboard");
  return { ok: true, message: `${paid} instalment${paid === 1 ? "" : "s"} recorded${skipped > 0 ? `, ${skipped} already recorded` : ""}.` };
}

const removeSchema = z.object({ accountId: z.string().uuid(), instalmentNo: z.coerce.number().int().min(1).max(600) });

/** Removes one RD instalment record (paid: reversed + tombstoned; missed: tombstoned). */
export async function removeRdInstalmentRecordAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = removeSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Unknown instalment." };
  const userId = await currentUserId();
  const result = await services().lending.removeRdInstalmentRecord.execute({
    userId,
    accountId: AccountId.from(parsed.data.accountId),
    instalmentNo: parsed.data.instalmentNo,
  });
  if (!result.ok) return { ok: false, message: result.error.message };
  revalidatePath("/deposits");
  revalidatePath("/transactions");
  revalidatePath("/dashboard");
  return {
    ok: true,
    message: result.value.removed === "INSTALMENT_PAID"
      ? `Instalment ${parsed.data.instalmentNo} payment reversed.`
      : `Instalment ${parsed.data.instalmentNo} missed mark removed.`,
  };
}

/** Safe edits: name, institution, rate, FD maturity, RD tenure, auto-debit. */
export async function editDepositAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = editDepositSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) (fieldErrors[String(issue.path[0])] ??= []).push(issue.message);
    return { ok: false, message: "Check the highlighted fields.", fieldErrors };
  }
  const v = parsed.data;
  const userId = await currentUserId();
  const result = await services().lending.editDeposit.execute({
    userId,
    accountId: AccountId.from(v.accountId),
    name: v.name,
    institution: v.institution === undefined ? undefined : v.institution || null,
    rate: v.rate ? Rate.annual(v.rate) : undefined,
    maturesOn: v.maturesOn ? CalendarDate.parse(v.maturesOn) : undefined,
    months: v.months ? Number(v.months) : undefined,
    autoDebit: v.autoDebitShown ? v.autoDebit === "on" : undefined,
  });
  if (!result.ok) {
    const fieldErrors = result.error instanceof ValidationError ? { ...result.error.fieldErrors } : undefined;
    return { ok: false, message: result.error.message, fieldErrors };
  }
  revalidatePath("/deposits");
  revalidatePath("/accounts");
  revalidatePath("/dashboard");
  return { ok: true, message: `${result.value.name} updated.` };
}

/* ═══ Slice 3: PPF / EPF / NPS contributions ══════════════════════════ */

function schemeDraft(row: SchemeRowInput, extra: { kind?: "CONTRIBUTION" | "OPENING_BALANCE" | "PASSBOOK_YEAR"; financialYear?: string; sipDueOn?: string } = {}): SchemeDraft {
  const m = (v: string) => (v ? Money.fromRupees(v) : Money.zero());
  const employee = m(row.employee);
  const employer = m(row.employer);
  const voluntary = m(row.voluntary);
  const epfTotal = employee.plus(employer).plus(voluntary);
  const units = row.units ? Quantity.fromString(row.units) : null;
  const nav = row.nav ? UnitPrice.of(row.nav) : null;
  // NPS: amount may be left blank when units × NAV give it.
  const amount = row.amount ? m(row.amount) : epfTotal.isPositive ? epfTotal : units && nav ? nav.times(units) : Money.zero();
  return {
    kind: extra.kind ?? "CONTRIBUTION",
    on: CalendarDate.parse(row.on),
    financialYear: extra.financialYear,
    amount,
    employee,
    employer,
    voluntary,
    npsScheme: row.npsScheme ?? null,
    units,
    nav,
    sipDueOn: extra.sipDueOn ? CalendarDate.parse(extra.sipDueOn) : null,
  };
}

function schemeDone(message: string): DepositActionState {
  revalidatePath("/deposits");
  revalidatePath("/accounts");
  revalidatePath("/transactions");
  revalidatePath("/dashboard");
  return { ok: true, message };
}

function schemeFail(error: Error): DepositActionState {
  const fieldErrors = error instanceof ValidationError ? { ...error.fieldErrors } : undefined;
  return { ok: false, message: error.message, fieldErrors };
}

/** Add entry, opening balance, EPF passbook year, or edit one row (replaceRowId). */
export async function addSchemeContributionAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = parseWith(addContributionSchema, Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  const input = parsed.value;
  const userId = await currentUserId();
  await ensureSeeded(userId);
  const result = await services().lending.recordContributions.execute({
    userId,
    accountId: AccountId.from(input.accountId),
    fromAccountId: input.kind === "OPENING_BALANCE" || !input.fromAccountId ? null : AccountId.from(input.fromAccountId),
    requestKey: input.requestKey,
    replaceRowId: input.replaceRowId,
    drafts: [schemeDraft(input, { kind: input.kind, financialYear: input.financialYear, sipDueOn: input.sipDueOn })],
  });
  if (!result.ok) return schemeFail(result.error);
  const warn = result.value.warnings.length > 0 ? ` Note: ${result.value.warnings.join(" ")}` : "";
  return schemeDone(`${input.replaceRowId ? "Updated" : "Saved"}.${warn}`);
}

/** Backfill / paste: many rows in one atomic batch. */
export async function backfillSchemeAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = parseWith(backfillSchema, Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  const input = parsed.value;
  const userId = await currentUserId();
  await ensureSeeded(userId);
  const result = await services().lending.recordContributions.execute({
    userId,
    accountId: AccountId.from(input.accountId),
    fromAccountId: input.fromAccountId ? AccountId.from(input.fromAccountId) : null,
    requestKey: input.requestKey,
    source: input.source,
    drafts: input.rows.map((row) => schemeDraft(row)),
  });
  if (!result.ok) return schemeFail(result.error);
  const warn = result.value.warnings.length > 0 ? ` Note: ${result.value.warnings.slice(0, 3).join(" ")}` : "";
  return schemeDone(`${result.value.saved} contribution${result.value.saved === 1 ? "" : "s"} saved.${warn}`);
}

/** Remove a stored row (reversal + tombstone) or undo a skip. */
export async function removeSchemeContributionAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = removeContributionSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Unknown contribution." };
  const userId = await currentUserId();
  const result = await services().lending.deleteContribution.execute({ userId, accountId: AccountId.from(parsed.data.accountId), rowId: parsed.data.rowId });
  if (!result.ok) return schemeFail(result.error);
  return schemeDone(result.value.removed === "SIP_SKIP" ? "Skip removed — that SIP date counts as paid again (auto · assumed)." : "Removed. Any money it moved was reversed.");
}

/** Skip an assumed-paid SIP date. */
export async function skipSchemeSipAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = skipSipSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Unknown SIP date." };
  const userId = await currentUserId();
  const result = await services().lending.skipSip.execute({ userId, accountId: AccountId.from(parsed.data.accountId), dueOn: CalendarDate.parse(parsed.data.dueOn) });
  if (!result.ok) return schemeFail(result.error);
  return schemeDone(`${parsed.data.dueOn} marked skipped.`);
}

/** Set, change from a date, or stop a SIP. */
export async function configureSchemeSipAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = parseWith(sipSchema, Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  const input = parsed.value;
  const userId = await currentUserId();
  const m = (v: string) => (v ? Money.fromRupees(v) : undefined);
  if (!input.stop && !input.day) return { ok: false, message: "Pick the day of the month.", fieldErrors: { day: ["Required"] } };
  const mode = input.mode ?? "AUTO";
  const result = await services().lending.configureSip.execute({
    userId,
    accountId: AccountId.from(input.accountId),
    from: CalendarDate.parse(input.from),
    plan: input.stop
      ? null
      : {
          day: input.day!,
          amount: m(input.amount) ?? Money.zero(),
          employee: m(input.employee),
          employer: m(input.employer),
          voluntary: m(input.voluntary),
          fromAccountId: input.fromAccountId ? AccountId.from(input.fromAccountId) : null,
          npsScheme: input.npsScheme ?? null,
          mode,
          frequency: input.frequency,
        },
  });
  if (!result.ok) return schemeFail(result.error);
  if (input.stop) return schemeDone(`SIP stopped from ${input.from}. Only recorded contributions count after that.`);
  return schemeDone(
    mode === "AUTO"
      ? `SIP saved from ${input.from} (Auto). Due dates up to today count as paid (auto · assumed) unless you skip or edit them.`
      : mode === "WALLET"
      ? `SIP saved from ${input.from} (Wallet). Only payments synced from your linked Wallet account count.`
      : `SIP saved from ${input.from} (Manual). Nothing is assumed — record each payment with Add entry or Backfill.`,
  );
}

/** Phase 2: record the actual interest credited for one PPF/EPF financial year. */
export async function recordSchemeInterestAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = parseWith(schemeInterestSchema, Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  const input = parsed.value;
  const userId = await currentUserId();
  await ensureSeeded(userId);
  const result = await services().lending.recordSchemeInterest.execute({
    userId,
    accountId: AccountId.from(input.accountId),
    financialYear: input.financialYear,
    amount: Money.fromRupees(input.amount),
    requestKey: input.requestKey,
  });
  if (!result.ok) return schemeFail(result.error);
  return schemeDone(`Actual interest for ${input.financialYear} saved (${rupee(Money.fromRupees(input.amount))}). It replaces the estimate for that year.`);
}

const yearRateSchema = z.object({
  accountId: z.string().uuid(),
  financialYear: z.string().regex(/^\d{4}-\d{2}$/),
  rate: z.string().trim().transform((v) => v.replace(/[%\s]/g, "")).refine((v) => v === "" || /^\d{1,2}(\.\d{1,3})?$/.test(v), "Enter a rate like 7.1, or leave blank"),
});

/** Sets one PPF/EPF year's rate for this account; blank clears it (official/shared applies). */
export async function setYearRateAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = yearRateSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the rate.", fieldErrors: { rate: [parsed.error.issues[0]?.message ?? "Invalid"] } };
  const userId = await currentUserId();
  const v = parsed.data;
  const result = await services().lending.setAccountSchemeRate.execute({
    userId,
    accountId: AccountId.from(v.accountId),
    financialYear: v.financialYear,
    rate: v.rate === "" ? null : Rate.annual(v.rate),
  });
  if (!result.ok) return { ok: false, message: result.error.message, fieldErrors: result.error instanceof ValidationError ? { ...result.error.fieldErrors } : undefined };
  revalidatePath("/deposits");
  return { ok: true, message: result.value.set ? `${v.financialYear} now uses ${v.rate}%.` : `${v.financialYear} is back to the official rate.` };
}

const splitSchema = z.object({
  accountId: z.string().uuid(),
  splitToAccountId: z.string().uuid().or(z.literal("")),
  splitPercent: z.string().trim().transform((v) => v.replace(/[%\s]/g, "")).refine((v) => v === "" || /^\d{1,2}(\.\d{1,2})?$/.test(v), "Enter a share like 25, or leave blank"),
});

/** NPS Tier I: the share of every synced Wallet payment that goes to Tier II. Blank clears it. */
export async function setDepositSplitAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = splitSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the share.", fieldErrors: { splitPercent: [parsed.error.issues[0]?.message ?? "Invalid"] } };
  const userId = await currentUserId();
  const v = parsed.data;
  const clear = v.splitToAccountId === "" || v.splitPercent === "";
  const result = await services().lending.setDepositSplit.execute({
    userId,
    accountId: AccountId.from(v.accountId),
    toAccountId: clear ? null : AccountId.from(v.splitToAccountId),
    percent: clear ? null : v.splitPercent,
  });
  if (!result.ok) return { ok: false, message: result.error.message, fieldErrors: result.error instanceof ValidationError ? { ...result.error.fieldErrors } : undefined };
  revalidatePath("/deposits");
  return { ok: true, message: result.value.set ? `${v.splitPercent}% of each synced payment now goes to Tier II.` : "Split removed: synced payments stay in Tier I." };
}

/** Official rates editor: add one dated PPF/EPF rate. Translation only; the use case validates. */
export async function addOfficialRateAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = parseWith(officialRateSchema, Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  const v = parsed.value;
  const userId = await currentUserId();
  const result = await services().lending.addOfficialRate.execute({
    userId,
    scheme: v.scheme,
    effectiveFrom: v.effectiveFrom,
    percent: v.percent,
    declaredOn: v.declaredOn ?? null,
    sourceNote: v.sourceNote ?? null,
  });
  if (!result.ok) return schemeFail(result.error);
  return schemeDone(`${v.scheme} ${v.percent}% from ${v.effectiveFrom} saved.`);
}

/** Official rates editor: remove one row (tombstoned by the store). */
export async function removeOfficialRateAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = parseWith(removeOfficialRateSchema, Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  const userId = await currentUserId();
  const result = await services().lending.removeOfficialRate.execute({ userId, id: parsed.value.id });
  if (!result.ok) return schemeFail(result.error);
  return schemeDone("Rate removed.");
}

/**
 * NPS investment plan (plan step 5): choice, Active allocation, assumed returns,
 * Tier II target date, subscriber type. Percent → basis points in the form schema;
 * the use case owns the rules (sum 100, caps) and the ownership check. Not a ledger
 * write: the projection it feeds never reaches net worth.
 */
export async function setNpsPlanAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = parseNpsPlanForm(Object.fromEntries(formData));
  if (!parsed.ok) return { ok: false, message: parsed.message, fieldErrors: parsed.fieldErrors };
  const userId = await currentUserId();
  const result = await services().lending.setNpsPlan.execute({ userId, accountId: AccountId.from(parsed.accountId), plan: parsed.plan });
  if (!result.ok) return { ok: false, message: result.error.message, fieldErrors: result.error instanceof ValidationError ? { ...result.error.fieldErrors } : undefined };
  revalidatePath("/deposits");
  return { ok: true, message: parsed.plan ? "Investment plan saved. The projection is updated." : "Investment plan cleared." };
}

const npsFundManagerSchema = z.object({
  accountId: z.string().uuid(),
  pfmId: z.string().regex(/^(SM\d{3})?$/),
});

/** Pick (or clear, with an empty pfmId) the pension fund manager of an NPS account. */
export async function setNpsFundManagerAction(_previous: DepositActionState | null, formData: FormData): Promise<DepositActionState> {
  const parsed = npsFundManagerSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Pick a fund manager from the list.", fieldErrors: { pfmId: ["Unknown"] } };
  const userId = await currentUserId();
  const result = await services().lending.setNpsFundManager.execute({
    userId,
    accountId: AccountId.from(parsed.data.accountId),
    pfmId: parsed.data.pfmId || null,
  });
  if (!result.ok) return schemeFail(result.error);
  revalidatePath("/worth");
  return schemeDone(
    parsed.data.pfmId
      ? "Fund manager saved. Once every payment has units, Value today uses the latest NPS Trust NAV."
      : "Fund manager cleared. NPS is shown at cost.",
  );
}
