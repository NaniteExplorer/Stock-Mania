"use client";

import * as React from "react";
import { WALLET_SETTINGS_HREF, WalletSettingsLink } from "./wallet-settings-link";
import { useRouter } from "next/navigation";
import { rupee } from "@/core/format";
import { Money } from "@/core/money";
import { Button } from "@/components/ui/button";
import { FormModal } from "@/components/ui/form-modal";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dropdown } from "@/components/ui/dropdown";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  addSchemeContributionAction,
  backfillSchemeAction,
  closePpfEarlyAction,
  configureSchemeSipAction,
  setYearRateAction,
  setDepositSplitAction,
  recordSchemeInterestAction,
  removeSchemeContributionAction,
  skipSchemeSipAction,
  type DepositActionState,
} from "./actions";
import { Sheet } from "./deposit-lifecycle";
import OfficialRates from "./official-rates";
import { NPS_CHOICE_LABEL } from "./nps-plan-schema";
import { NpsPlanForm, type NpsPlanView } from "./nps-plan";
import type { OfficialRateView } from "@/app/lending.usecases";
import type { FundingAccount } from "./add-deposit-form";
import { parseSchemeCsv, type SchemeRowInput } from "./scheme-schema";
import type { SchemeRowKind, SchemeRowSource, SipMode } from "@/domain/scheme-contribution";
import styles from "@/ui/deposits/deposit-lifecycle.module.css";
import { useRowMenuItem } from "./row-menu";
import { dayLabel, percentLabel, unitsLabel } from "./format";

import { useKeptForm } from "@/ui/use-kept-form";
/**
 * PPF / EPF / NPS contributions on /deposits (slice 3): Add entry, Contributions
 * (history with edit, remove, skip), SIP, and a bulk backfill sheet with a
 * generated editable schedule and a paste/CSV tab. Same native-dialog sheets as
 * the FD/RD lifecycle.
 */
export interface SchemeRowView {
  readonly id: string | null;
  readonly kind: SchemeRowKind;
  /** Phase 2: where the row came from; INTEREST_CREDIT rows are MANUAL or WALLET. */
  readonly source: SchemeRowSource;
  readonly on: string;
  readonly financialYear: string;
  readonly amount: string;
  readonly employee: string;
  readonly employer: string;
  readonly voluntary: string;
  readonly npsScheme: string | null;
  readonly units: string | null;
  readonly nav: string | null;
  readonly sipDueOn: string | null;
  readonly derived: boolean;
  readonly legacy: boolean;
  readonly fromAccountId: string | null;
}

export interface SipView {
  readonly startOn: string;
  readonly day: number;
  readonly amount: string;
  readonly employee: string;
  readonly employer: string;
  readonly voluntary: string;
  readonly fromAccountId: string | null;
  readonly npsScheme: string | null;
  /** AUTO: due dates assumed paid. MANUAL: only recorded rows count. WALLET: only synced Wallet payments count. */
  readonly mode: SipMode;
  readonly frequency: Frequency;
}

type Frequency = "MONTHLY" | "QUARTERLY" | "HALF_YEARLY" | "YEARLY";
const FREQUENCIES: readonly { value: Frequency; label: string; step: number }[] = [
  { value: "MONTHLY", label: "Monthly", step: 1 },
  { value: "QUARTERLY", label: "Quarterly", step: 3 },
  { value: "HALF_YEARLY", label: "Half-yearly", step: 6 },
  { value: "YEARLY", label: "Yearly", step: 12 },
];

export interface SchemeProps {
  readonly accountId: string;
  readonly name: string;
  readonly kind: "PPF" | "EPF" | "NPS";
  readonly rows: readonly SchemeRowView[];
  readonly sip: SipView | null;
  readonly unitsPending: boolean;
  readonly accounts: readonly FundingAccount[];
  readonly accountsFailed: boolean;
  readonly today: string;
  /** PPF only: premature-closure terms, worked out for today on the server. */
  readonly ppfClosure?: PpfClosureView;
  /** The deposit has ended (closed early): only history stays available. */
  readonly ended?: boolean;
  /** PPF/EPF: every financial year since opening with the rate the maths uses. */
  readonly rates?: readonly RateYearView[];
  /** NPS Tier I: where a share of each synced Wallet payment goes. */
  readonly npsSplit?: NpsSplitView;
  /** Phase 2: the Wallet account linked to this deposit, or null when none is. */
  readonly walletAccountName?: string | null;
  /** Phase 2 step 2: the shared official rates (PPF/EPF), or null when they could not be read. */
  readonly officialRates?: readonly OfficialRateView[] | null;
  /** NPS only: the investment plan behind the projection (plan step 5). */
  readonly npsPlan?: NpsPlanView;
}

export interface NpsSplitView {
  readonly toAccountId: string | null;
  readonly percent: string | null;
  readonly tier2: readonly { readonly id: string; readonly name: string }[];
}

export interface RateYearView {
  readonly financialYear: string;
  readonly percent: string | null;
  readonly source: "ACCOUNT" | "SHARED" | "OFFICIAL" | "FALLBACK" | "NONE";
  /** Distinct month rates when the year had more than one; `percent` is then their month-weighted average. */
  readonly percents?: readonly string[];
  /** An official rate carried forward because the year is not yet declared. */
  readonly provisional?: boolean;
  /** Phase 2: Kosh's computed interest for the year (decimal rupees), or null when not worked out. */
  readonly estimated?: string | null;
  /** The recorded actual interest (passbook / Wallet), or null when none is recorded. */
  readonly actual?: string | null;
  /** actual − estimated, or null without an actual. */
  readonly difference?: string | null;
}

export interface PpfClosureView {
  /** First day closure is allowed (after five complete financial years). */
  readonly earliestOn: string;
  readonly eligible: boolean;
  /** If closed today: proceeds, the value without the penalty, and the difference. */
  readonly proceeds: string;
  readonly normalValue: string;
  readonly penaltyImpact: string;
}

type SheetKind = "add" | "history" | "sip" | "backfill" | "close" | "rates" | "official" | "split" | "plan" | null;
const NOT_TRACKED = "";
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const fmt = (decimal: string) => rupee(Money.fromRupees(decimal || "0"));
/** A typed amount as Money for a live preview; blank or malformed counts as zero (the server validates). */
export function draftMoney(value: string | undefined): Money {
  const text = (value ?? "").trim();
  if (text === "") return Money.zero();
  try {
    return Money.fromRupees(text);
  } catch {
    return Money.zero();
  }
}
/** A difference with an explicit sign: "+" when above zero; rupee() already marks a negative. */
const signed = (decimal: string) => {
  const money = Money.fromRupees(decimal);
  return money.isPositive ? `+${rupee(money)}` : rupee(money);
};

function useScheme(action: (prev: DepositActionState | null, data: FormData) => Promise<DepositActionState>) {
  const [state, formAction, pending] = React.useActionState(action, null);
  const error = (field: string) => state?.fieldErrors?.[field]?.[0];
  return { state, formAction, pending, error };
}

function Outcome({ state }: { state: DepositActionState | null }) {
  return (
    <div aria-live="polite">
      {state && <p className={state.ok ? styles.ok : styles.error} role={state.ok ? "status" : "alert"}>{state.message}</p>}
    </div>
  );
}

function PaidFrom({ accounts, failed, defaultValue, name = "fromAccountId" }: { accounts: readonly FundingAccount[]; failed: boolean; defaultValue?: string | null; name?: string }) {
  if (failed) return <p className={styles.error} role="alert">Your accounts could not be loaded. You can still save it as not paid from a tracked account.</p>;
  return (
    <Field name={name} label="Paid from" hint="Pick the bank it left. Salary deductions and cash: leave as not tracked — it is booked to equity, never income.">
      {(p) => (
        <Dropdown
          {...p}
          name={name}
          defaultValue={defaultValue ?? NOT_TRACKED}
          options={[{ value: NOT_TRACKED, label: "Not from a tracked account" }, ...accounts.map((a) => ({ value: a.id, label: a.label }))]}
        />
      )}
    </Field>
  );
}

/** The amount inputs for one row, per kind. */
function AmountFields({ kind, initial }: { kind: SchemeProps["kind"]; initial?: Partial<SchemeRowView> }) {
  if (kind === "EPF") {
    return (
      <div className={styles.grid3}>
        <Field name="employee" label="Employee">{(p) => <Input {...p} name="employee" inputMode="decimal" defaultValue={initial?.employee ?? ""} />}</Field>
        <Field name="employer" label="Employer">{(p) => <Input {...p} name="employer" inputMode="decimal" defaultValue={initial?.employer ?? ""} />}</Field>
        <Field name="voluntary" label="VPF">{(p) => <Input {...p} name="voluntary" inputMode="decimal" defaultValue={initial?.voluntary ?? ""} />}</Field>
      </div>
    );
  }
  return (
    <>
      <Field name="amount" label="Amount (₹)" required={kind === "PPF"}>{(p) => <Input {...p} name="amount" inputMode="decimal" defaultValue={initial?.amount ?? ""} />}</Field>
      {kind === "NPS" && (
        <div className={styles.grid3}>
          <Field name="npsScheme" label="Scheme">
            {(p) => <Dropdown {...p} name="npsScheme" defaultValue={initial?.npsScheme ?? ""} options={[{ value: "", label: "—" }, ...["E", "C", "G", "A"].map((s) => ({ value: s, label: s }))]} />}
          </Field>
          <Field name="units" label="Units" hint="Optional">{(p) => <Input {...p} name="units" inputMode="decimal" defaultValue={initial?.units ?? ""} />}</Field>
          <Field name="nav" label="NAV" hint="Optional">{(p) => <Input {...p} name="nav" inputMode="decimal" defaultValue={initial?.nav ?? ""} />}</Field>
        </div>
      )}
    </>
  );
}

export default function SchemeContributions(props: SchemeProps) {
  const [open, setOpen] = React.useState<SheetKind>(null);
  const [editing, setEditing] = React.useState<SchemeRowView | null>(null);
  const close = () => {
    setOpen(null);
    setEditing(null);
  };
  const item = (sheet: Exclude<SheetKind, null>, label: string, order: number, show: unknown) =>
    show ? { label, order, onSelect: () => setOpen(sheet) } : null;
  useRowMenuItem("sc-payments", item("history", "Payments", 20, true));
  useRowMenuItem("sc-sip", item("sip", props.sip ? "SIP" : "Set up SIP", 25, !props.ended));
  useRowMenuItem("sc-backfill", item("backfill", "Backfill history", 30, !props.ended));
  useRowMenuItem("sc-rates", item("rates", "Rates by year", 35, !props.ended && props.rates));
  useRowMenuItem("sc-split", item("split", "Tier I / II split", 40, !props.ended && props.npsSplit));
  useRowMenuItem("sc-plan", item("plan", "Investment plan", 45, !props.ended && props.npsPlan));
  useRowMenuItem("sc-close", item("close", "Close early", 50, !props.ended && props.ppfClosure));
  // DUI.5: an unlinked scheme can start syncing from Wallet without setting up a SIP.
  const router = useRouter();
  useRowMenuItem("sc-wallet", !props.ended && props.walletAccountName === null
    ? { label: "Sync from Wallet", order: 15, onSelect: () => router.push(WALLET_SETTINGS_HREF) }
    : null);
  return (
    <div className={styles.actions}>
      {props.kind === "NPS" && props.unitsPending && <span className={styles.pending}>Units pending</span>}
      {!props.ended && <Button size="sm" variant="outline" onClick={() => setOpen("add")}>Add entry</Button>}
      {/* "Payments" on both RD and scheme rows (2026-12-22, owner request for one vocabulary); secondary actions live in the row's "⋯" menu. */}

      <Sheet open={open === "add"} onClose={close} eyebrow={editing ? `Edit ${dayLabel(editing.on)}` : "Add entry"} title={props.name}>
        <AddForm key={editing?.id ?? editing?.on ?? "new"} {...props} editing={editing} />
      </Sheet>
      <Sheet open={open === "history"} onClose={close} eyebrow="Payments" title={props.name}>
        <History {...props} onEdit={(row) => { setEditing(row); setOpen("add"); }} />
      </Sheet>
      <Sheet open={open === "sip"} onClose={close} eyebrow="Regular contribution (SIP)" title={props.name}>
        <SipForm {...props} />
      </Sheet>
      <Sheet open={open === "backfill"} onClose={close} eyebrow="Backfill history" title={props.name}>
        <Backfill {...props} />
      </Sheet>
      {props.npsSplit && (
        <Sheet open={open === "split"} onClose={close} eyebrow="Tier I / II split" title={props.name}>
          <SplitForm accountId={props.accountId} split={props.npsSplit} />
        </Sheet>
      )}
      {props.npsPlan && (
        <Sheet open={open === "plan"} onClose={close} eyebrow="Investment plan" title={props.name}>
          <NpsPlanForm key={open === "plan" ? "open" : "closed"} accountId={props.accountId} plan={props.npsPlan} />
        </Sheet>
      )}
      {props.rates && (
        <Sheet open={open === "rates"} onClose={close} eyebrow="Rates by year" title={props.name}>
          <RatesTable accountId={props.accountId} rates={props.rates} rows={props.rows} />
          {props.officialRates !== undefined && (
            <div className={styles.sheetFooter}>
              <Button size="sm" variant="outline" onClick={() => setOpen("official")}>Manage official rates</Button>
            </div>
          )}
        </Sheet>
      )}
      {props.officialRates !== undefined && (props.kind === "PPF" || props.kind === "EPF") && (
        <Sheet open={open === "official"} onClose={() => setOpen("rates")} eyebrow="Official rates" title="PPF and EPF">
          <OfficialRates rates={props.officialRates} defaultScheme={props.kind} inSheet />
        </Sheet>
      )}
      {props.ppfClosure && (
        <Sheet open={open === "close"} onClose={close} eyebrow="Close early" title={props.name}>
          <ClosePpfForm {...props} closure={props.ppfClosure} />
        </Sheet>
      )}
    </div>
  );
}

/** PPF premature closure: allowed after five complete FYs; every year's interest at 1% less. */
function ClosePpfForm(props: SchemeProps & { closure: PpfClosureView }) {
  const { state, formAction, pending, error } = useScheme(closePpfEarlyAction);
  const formActionKept = useKeptForm(formAction, state);
  const { closure } = props;
  if (!closure.eligible) {
    return (
      <div className={styles.body}>
        <p className={styles.lede}>
          A PPF can be closed early only after five complete financial years — for this account, from <strong>{dayLabel(closure.earliestOn)}</strong>.
          Until then the money stays locked in (partial withdrawals aside).
        </p>
      </div>
    );
  }
  return (
    <form {...formActionKept} className={styles.body} aria-busy={pending || undefined}>
      <input type="hidden" name="accountId" value={props.accountId} />
      <p className={styles.lede}>
        Allowed for serious illness, higher education or a change of residency. Interest for every year since opening is recomputed at 1% less, up to the end of last month.
      </p>
      <dl className={styles.breakdown}>
        <dt>Value without the penalty</dt><dd>{fmt(closure.normalValue)}</dd>
        <dt>Penalty impact (1% less interest)</dt><dd>−{fmt(closure.penaltyImpact)}</dd>
        <dt className={styles.total}>You receive if closed today</dt><dd className={styles.total}>{fmt(closure.proceeds)}</dd>
      </dl>
      <Field name="closedOn" label="Closed on" required hint="The figures above are for today; another date is worked out when you confirm." error={error("closedOn")}>
        {(p) => <Input {...p} type="date" name="closedOn" required defaultValue={props.today} min={closure.earliestOn} max={props.today} />}
      </Field>
      {props.accountsFailed ? (
        <p className={styles.error} role="alert">Your accounts could not be loaded, so there is nowhere to pay the money into. Try again later.</p>
      ) : (
        <Field name="destinationAccountId" label="Paid into" required error={error("destinationAccountId")}>
          {(p) => <Dropdown {...p} name="destinationAccountId" options={props.accounts.map((a) => ({ value: a.id, label: a.label }))} />}
        </Field>
      )}
      <Outcome state={state} />
      <div className={styles.footer}>
        <Button type="submit" loading={pending} disabled={props.accountsFailed || props.accounts.length === 0 || state?.ok}>Close PPF</Button>
      </div>
    </form>
  );
}

function AddForm(props: SchemeProps & { editing: SchemeRowView | null }) {
  const { state, formAction, pending, error } = useScheme(addSchemeContributionAction);
  const formActionKept = useKeptForm(formAction, state);
  const [key] = React.useState(newKey);
  const edit = props.editing;
  const [kind, setKind] = React.useState<string>(edit && edit.kind !== "SIP_SKIP" && edit.kind !== "INTEREST_CREDIT" ? edit.kind : "CONTRIBUTION");
  const kinds = [
    { value: "CONTRIBUTION", label: "Contribution" },
    { value: "OPENING_BALANCE", label: "Opening balance (before tracking)" },
    ...(props.kind === "NPS" ? [] : [{ value: "PASSBOOK_YEAR", label: "Passbook total for a year" }]),
  ];
  return (
    <form {...formActionKept} className={styles.body} aria-busy={pending || undefined}>
      <input type="hidden" name="accountId" value={props.accountId} />
      <input type="hidden" name="requestKey" value={key} />
      {edit?.id && !edit.derived && <input type="hidden" name="replaceRowId" value={edit.id} />}
      {edit?.sipDueOn && <input type="hidden" name="sipDueOn" value={edit.sipDueOn} />}
      <p className={styles.lede}>
        {edit
          ? edit.derived
            ? "This SIP payment is assumed. Change it to what actually went in."
            : "Editing reverses the original entry and records this one — nothing is changed in place."
          : "A second deposit in the same year adds to the first."}
      </p>
      {!edit && (
        <Field name="kind" label="What is it">
          {(p) => <Dropdown {...p} name="kind" value={kind} onValueChange={setKind} options={kinds} />}
        </Field>
      )}
      {edit && <input type="hidden" name="kind" value={kind} />}
      <div className={styles.grid2}>
        <Field name="on" label={kind === "OPENING_BALANCE" ? "Balance as on" : "Date"} required error={error("on")}>
          {(p) => <Input {...p} type="date" name="on" max={props.today} defaultValue={edit?.on ?? props.today} />}
        </Field>
        {kind === "PASSBOOK_YEAR" && (
          <Field name="financialYear" label="Financial year" required error={error("financialYear")}>
            {(p) => <Input {...p} name="financialYear" placeholder="2024-25" defaultValue={edit?.financialYear ?? ""} />}
          </Field>
        )}
      </div>
      <AmountFields kind={props.kind} initial={edit ?? undefined} />
      {kind !== "OPENING_BALANCE" && <PaidFrom accounts={props.accounts} failed={props.accountsFailed} defaultValue={edit?.fromAccountId} />}
      {kind === "PASSBOOK_YEAR" && <p className={styles.warn}>A passbook total covers the whole year: monthly rows in that year stop counting, so nothing is added twice.</p>}
      <Outcome state={state} />
      <div className={styles.footer}>
        <Button type="submit" loading={pending} disabled={state?.ok}>{edit ? "Save change" : "Save"}</Button>
      </div>
    </form>
  );
}

/** NPS: one Wallet payment covers both tiers; this share of it is moved on to Tier II. */
function SplitForm({ accountId, split }: { accountId: string; split: NpsSplitView }) {
  const { state, formAction, pending, error } = useScheme(setDepositSplitAction);
  const formActionKept = useKeptForm(formAction, state);
  if (split.tier2.length === 0) {
    return <p className={styles.lede}>Add your NPS Tier II account as a deposit first (kind NPS, tier II); then choose how much of each payment goes to it.</p>;
  }
  return (
    <form {...formActionKept} className={styles.body}>
      <p className={styles.lede}>
        Each NPS payment synced from Wallet is split: this share moves from Tier I to Tier II as a Tier II contribution; the rest stays
        in Tier I. Payments already linked keep their split. Clear the share to stop splitting.
      </p>
      <input type="hidden" name="accountId" value={accountId} />
      <Field name="splitToAccountId" label="Tier II deposit" error={error("splitToAccountId")}>
        {(p) => (
          <Dropdown
            {...p}
            name="splitToAccountId"
            defaultValue={split.toAccountId ?? split.tier2[0]!.id}
            options={split.tier2.map((t) => ({ value: t.id, label: t.name }))}
          />
        )}
      </Field>
      <Field name="splitPercent" label="Tier II share (% of each payment)" hint="e.g. 20 sends ₹200 of a ₹1,000 payment to Tier II." error={error("splitPercent")}>
        {(p) => <Input {...p} name="splitPercent" defaultValue={split.percent ?? ""} inputMode="decimal" placeholder="20" className="tabular-nums" />}
      </Field>
      <Button type="submit" loading={pending}>Save split</Button>
      <Outcome state={state} />
    </form>
  );
}

const RATE_SOURCE: Record<RateYearView["source"], string> = {
  ACCOUNT: "This account",
  SHARED: "Your rate",
  OFFICIAL: "Official",
  FALLBACK: "Account rate",
  NONE: "No rate",
};

/** "7.78% avg (7.90 / 7.80 / 7.60)" for a year whose rate changed mid-year. */
function averageText(percent: string, percents: readonly string[]): string {
  return `${percentLabel(percent)} avg (${percents.map(percentLabel).join(" / ")})`;
}

/** Dated rate history: one row per financial year — its rate, where the rate came from, and the interest it earned. */
function RatesTable({ accountId, rates, rows }: { accountId: string; rates: readonly RateYearView[]; rows: readonly SchemeRowView[] }) {
  const [open, setOpen] = React.useState<{ year: string; panel: "rate" | "actual" } | null>(null);
  const credits = rows.filter((row) => row.kind === "INTEREST_CREDIT");
  const close = () => setOpen(null);
  return (
    <>
      <p className={styles.lede}>
        Each year earns interest at that year&apos;s rate. Override a rate for this account, or enter the interest your passbook shows to
        replace the estimate.
      </p>
      {rates.some((year) => year.source === "NONE") && (
        <p className={styles.error} role="alert">Years marked &quot;No rate&quot; earn nothing until you enter their rate.</p>
      )}
      {rates.length === 0 ? (
        <p className={styles.empty}>No financial years yet.</p>
      ) : (
        <ul className={styles.years} aria-label="Rates and interest by financial year, newest first">
          {[...rates].reverse().map((year) => {
            const yearCredits = credits.filter((row) => row.financialYear === year.financialYear);
            const panel = open?.year === year.financialYear ? open.panel : null;
            const rateText = year.percents && year.percents.length > 1 && year.percent
              ? averageText(year.percent, year.percents)
              : year.percent ? `${percentLabel(year.percent)} a year` : "No rate";
            return (
              <li key={year.financialYear} className={styles.year}>
                <div className={styles.yearHead}>
                  <span className={styles.yearLabel}>
                    FY {year.financialYear}
                    <span className={styles.stateTag}>{RATE_SOURCE[year.source]}</span>
                    {year.provisional && (
                      <>
                        <span className={styles.stateTag} aria-hidden="true">Provisional</span>
                        <span className={styles.srOnly}>Provisional: not yet declared; using the last declared rate.</span>
                      </>
                    )}
                  </span>
                  <p className={styles.yearFigure}>
                    <span className={styles.srOnly}>{year.actual ? "Actual" : "Estimated"} interest for {year.financialYear}: </span>
                    {year.actual ? fmt(year.actual) : year.estimated ? fmt(year.estimated) : "—"}
                  </p>
                  <span className={styles.yearSub}>{rateText}</span>
                  <span className={styles.yearSubRight}>
                    {year.actual ? (
                      <>
                        Actual{year.difference && (
                          <> · <span className={year.difference.startsWith("-") ? styles.lossText : styles.gain}>{signed(year.difference)}</span> vs est. {year.estimated ? fmt(year.estimated) : "—"}</>
                        )}
                      </>
                    ) : "Estimated"}
                  </span>
                </div>
                {yearCredits.length > 0 && (
                  <ul className={styles.instalmentList} aria-label={`Actual interest entries for ${year.financialYear}`}>
                    {yearCredits.map((row, index) => (
                      <li key={row.id ?? `${row.on}:${index}`} className={styles.instalmentRow}>
                        <span className={styles.instalmentMeta}>
                          <span>{dayLabel(row.on)}</span>
                          <strong>{fmt(row.amount)}</strong>
                          <span className={styles.stateTag}>{row.source === "WALLET" ? "from Wallet" : "Recorded"}</span>
                        </span>
                        {row.source !== "WALLET" && row.id && (
                          <RowAction action={removeSchemeContributionAction} fields={{ accountId, rowId: row.id }} label="Remove" confirm={`Remove interest of ${fmt(row.amount)} on ${dayLabel(row.on)}?`} />
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {panel === "rate" && <YearRateForm accountId={accountId} year={year} onCancel={close} />}
                {panel === "actual" && <ActualInterestForm accountId={accountId} financialYear={year.financialYear} onCancel={close} />}
                {panel === null && (
                  <div className={styles.yearActions}>
                    <Button size="sm" variant="ghost" onClick={() => setOpen({ year: year.financialYear, panel: "rate" })} aria-label={`Change rate for ${year.financialYear}`}>Change rate</Button>
                    <Button size="sm" variant="ghost" onClick={() => setOpen({ year: year.financialYear, panel: "actual" })} aria-label={`Enter actual interest for ${year.financialYear}`}>Enter actual interest</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** One actual-interest figure for a FY; a fresh requestKey per submission, kept across a retry. */
function ActualInterestForm({ accountId, financialYear, onCancel }: { accountId: string; financialYear: string; onCancel: () => void }) {
  const keyRef = React.useRef<string | null>(null);
  const submit = React.useCallback(async (previous: DepositActionState | null, data: FormData) => {
    keyRef.current ??= newKey();
    data.set("requestKey", keyRef.current);
    const result = await recordSchemeInterestAction(previous, data);
    if (result.ok) keyRef.current = null;
    return result;
  }, []);
  const { state, formAction, pending, error } = useScheme(submit);
  const formActionKept = useKeptForm(formAction, state);
  const inputRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => inputRef.current?.focus(), []);
  return (
    <form {...formActionKept} className={`${styles.body} ${styles.flush}`} aria-busy={pending || undefined} aria-label={`Actual interest for ${financialYear}`}>
      <input type="hidden" name="accountId" value={accountId} />
      <input type="hidden" name="financialYear" value={financialYear} />
      <Field name="amount" label={`Interest credited in ${financialYear} (₹)`} required hint="The figure on your passbook for that year." error={error("amount") ?? error("financialYear")}>
        {(p) => <Input {...p} ref={inputRef} name="amount" inputMode="decimal" required placeholder="10650.00" className="tabular-nums" />}
      </Field>
      <Outcome state={state} />
      <div className={styles.footer}>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>{state?.ok ? "Done" : "Cancel"}</Button>
        <Button type="submit" size="sm" loading={pending}>Save actual</Button>
      </div>
    </form>
  );
}

function YearRateForm({ accountId, year, onCancel }: { accountId: string; year: RateYearView; onCancel: () => void }) {
  const { state, formAction, pending } = useScheme(setYearRateAction);
  const formActionKept = useKeptForm(formAction, state);
  const inputRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => inputRef.current?.focus(), []);
  return (
    <form {...formActionKept} className={styles.inlineForm} aria-busy={pending || undefined} aria-label={`Rate for ${year.financialYear}`}>
      <input type="hidden" name="accountId" value={accountId} />
      <input type="hidden" name="financialYear" value={year.financialYear} />
      <Input
        ref={inputRef}
        name="rate"
        aria-label={`Rate for ${year.financialYear} (% a year); leave empty to use the official rate`}
        defaultValue={year.source === "ACCOUNT" ? year.percent ?? "" : ""}
        placeholder={year.percent ?? "—"}
        inputMode="decimal"
        className="w-24 tabular-nums"
      />
      <span className={styles.yearSub}>% a year · empty uses official</span>
      <Button size="sm" type="submit" loading={pending}>Save</Button>
      <Button size="sm" variant="ghost" type="button" onClick={onCancel}>{state?.ok ? "Done" : "Cancel"}</Button>
      {state && <span className={state.ok ? styles.ok : styles.error} role={state.ok ? "status" : "alert"}>{state.message}</span>}
    </form>
  );
}

/** `confirm`: arm first, then "Confirm remove" / "Keep" (same pattern as the credit-health panel). */
function RowAction({ action, fields, label, variant = "ghost", confirm }: { action: (p: DepositActionState | null, d: FormData) => Promise<DepositActionState>; fields: Record<string, string>; label: string; variant?: "ghost" | "outline"; confirm?: string }) {
  const { state, formAction, pending } = useScheme(action);
  const formActionKept = useKeptForm(formAction, state);
  const [armed, setArmed] = React.useState(false);
  if (confirm && !armed && !state?.ok) {
    return <Button size="sm" variant={variant} type="button" onClick={() => setArmed(true)} aria-label={confirm.replace(/\?$/, "")}>{label}</Button>;
  }
  if (confirm && armed && !state?.ok) {
    return (
      <form {...formActionKept} className={styles.rowAction} aria-label={confirm}>
        {Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <span className={styles.srOnly} role="status">{confirm}</span>
        <Button size="sm" variant="destructive" type="submit" loading={pending} disabled={pending}>Confirm remove</Button>
        <Button size="sm" variant="ghost" type="button" onClick={() => setArmed(false)}>Keep</Button>
        {state && !state.ok && <span className={styles.error} role="alert">{state.message}</span>}
      </form>
    );
  }
  return (
    <form {...formActionKept} className={styles.rowAction}>
      {Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <Button size="sm" variant={variant} type="submit" loading={pending} disabled={state?.ok}>{label}</Button>
      {state && !state.ok && <span className={styles.error} role="alert">{state.message}</span>}
    </form>
  );
}

function History(props: SchemeProps & { onEdit: (row: SchemeRowView) => void }) {
  // Phase 2: actual-interest rows are managed in "Rates by year", not here.
  const rows = [...props.rows].filter((row) => row.kind !== "INTEREST_CREDIT").reverse();
  if (rows.length === 0) return <p className={styles.empty}>Nothing recorded yet. Use Add entry, set up a SIP, or backfill past payments.</p>;
  const tag = (row: SchemeRowView) =>
    row.kind === "SIP_SKIP" ? "Skipped" : row.derived ? "Assumed SIP payment" : row.kind === "OPENING_BALANCE" ? "Opening balance" : row.kind === "PASSBOOK_YEAR" ? `Passbook total ${row.financialYear}` : row.sipDueOn ? "SIP payment" : "Recorded";
  return (
    <ul className={styles.instalmentList} aria-label="Contributions, newest first">
      {rows.map((row, index) => (
        <li key={`${row.id ?? "d"}-${row.on}-${index}`} className={styles.instalmentRow}>
          <span className={styles.instalmentMeta}>
            <span>{dayLabel(row.on)}</span>
            {row.kind !== "SIP_SKIP" && <strong>{fmt(row.amount)}</strong>}
            {props.kind === "EPF" && row.kind !== "SIP_SKIP" && <span>Employee {fmt(row.employee)} · Employer {fmt(row.employer)} · VPF {fmt(row.voluntary)}</span>}
            {props.kind === "NPS" && row.kind === "CONTRIBUTION" && (row.units ? <span>{unitsLabel(row.units)}{row.npsScheme ? ` · scheme ${row.npsScheme}` : ""}</span> : <span className={styles.pending}>Units pending</span>)}
            {tag(row) && <span className={styles.stateTag}>{tag(row)}</span>}
          </span>
          <span className={styles.instalmentMeta}>
            {row.derived ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => props.onEdit(row)}>Edit</Button>
                <RowAction action={skipSchemeSipAction} fields={{ accountId: props.accountId, dueOn: row.sipDueOn ?? row.on }} label="Skip" />
              </>
            ) : row.kind === "SIP_SKIP" ? (
              <RowAction action={removeSchemeContributionAction} fields={{ accountId: props.accountId, rowId: row.id ?? "" }} label="Undo skip" />
            ) : (
              <>
                {!row.legacy && <Button size="sm" variant="ghost" onClick={() => props.onEdit(row)}>Edit</Button>}
                <RowAction action={removeSchemeContributionAction} fields={{ accountId: props.accountId, rowId: row.id ?? "" }} label="Remove" confirm={`Remove ${fmt(row.amount)} on ${dayLabel(row.on)}?`} />
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function SipForm(props: SchemeProps) {
  const { state, formAction, pending, error } = useScheme(configureSchemeSipAction);
  const formActionKept = useKeptForm(formAction, state);
  const [stop, setStop] = React.useState(false);
  const sip = props.sip;
  // Wallet is chosen only through "Sync from Wallet", as in the add form; the tabs are Auto | Manual.
  const [sync, setSync] = React.useState(sip?.mode === "WALLET");
  const [manualMode, setManualMode] = React.useState<SipMode>(sip?.mode === "MANUAL" ? "MANUAL" : "AUTO");
  const mode: SipMode = sync ? "WALLET" : manualMode;
  return (
    <form {...formActionKept} className={styles.body} aria-busy={pending || undefined}>
      <input type="hidden" name="accountId" value={props.accountId} />
      {!stop && <input type="hidden" name="mode" value={mode} />}
      {!stop && (
        <Checkbox
          label="Sync from Wallet"
          description="Only payments synced from your linked Wallet account count."
          checked={sync}
          onChange={(e) => setSync(e.target.checked)}
        />
      )}
      {error("mode") && <p className={styles.error} role="alert">{error("mode")}</p>}
      {!stop && !sync && (
        <SegmentedControl
          aria-label="How SIP payments are counted"
          options={SIP_MODE_OPTIONS}
          value={manualMode}
          onValueChange={(v) => setManualMode(v as SipMode)}
        />
      )}
      <p className={styles.lede}>
        {mode === "AUTO"
          ? "Auto: like an auto-debit RD, every due date up to today counts as paid (assumed) until you skip or edit it in Contributions."
          : mode === "WALLET"
            ? "Counts only payments synced from your linked Wallet account."
            : "Manual: nothing is assumed. Record each payment with Add entry, or use Backfill for many at once."}
        {sip ? ` Current: ${fmt(sip.amount)} on day ${sip.day}, since ${sip.startOn} (${SIP_MODE_LABEL[sip.mode]}). A change applies from the date you pick; earlier months keep their amounts.` : ""}
      </p>
      {!stop && mode === "WALLET" && <WalletLinkNote name={props.walletAccountName ?? null} />}
      <div className={styles.grid2}>
        <Field name="from" label={sip ? "Change from" : "First payment"} required error={error("from")}>
          {(p) => <Input {...p} type="date" name="from" defaultValue={sip ? props.today : ""} />}
        </Field>
        {!stop && (
          <Field name="day" label="Day of month" required error={error("day")}>
            {(p) => <Input {...p} name="day" type="number" min={1} max={31} defaultValue={sip?.day ?? 5} />}
          </Field>
        )}
      </div>
      {!stop && (
        <Field name="frequency" label="How often" error={error("frequency")}>
          {(p) => <Dropdown {...p} name="frequency" defaultValue={sip?.frequency ?? "MONTHLY"} options={FREQUENCIES.map(({ value, label }) => ({ value, label }))} />}
        </Field>
      )}
      {!stop && <AmountFields kind={props.kind} initial={sip ? { ...sip, units: null, nav: null } : undefined} />}
      {!stop && !sync && <PaidFrom accounts={props.accounts} failed={props.accountsFailed} defaultValue={sip?.fromAccountId} />}
      {sip && <Checkbox name="stop" label="Stop the SIP from this date" checked={stop} onChange={(e) => setStop(e.target.checked)} />}
      <Outcome state={state} />
      <div className={styles.footer}>
        <Button type="submit" loading={pending} disabled={state?.ok}>{stop ? "Stop SIP" : "Save SIP"}</Button>
      </div>
    </form>
  );
}

export const SIP_MODE_LABEL: Record<SipMode, string> = { AUTO: "Auto", MANUAL: "Manual", WALLET: "Wallet" };
export const SIP_MODE_OPTIONS: { value: SipMode; label: string }[] = [
  { value: "AUTO", label: SIP_MODE_LABEL.AUTO },
  { value: "MANUAL", label: SIP_MODE_LABEL.MANUAL },
];

/** Wallet mode: which Wallet account feeds this deposit, or where to link one. */
export function WalletLinkNote({ name }: { name: string | null }) {
  return name ? (
    <p className={styles.ok}>Linked to Wallet account: <strong>{name}</strong></p>
  ) : (
    <p className={styles.warn}>Link a Wallet account to this deposit in <WalletSettingsLink />.</p>
  );
}

interface DraftRow extends SchemeRowInput {
  readonly key: string;
}

function monthly(start: string, end: string, day: number, step = 1): string[] {
  const out: string[] = [];
  const [sy, sm] = start.split("-").map(Number);
  let y = sy;
  let m = sm;
  for (let guard = 0; guard < 600; guard += 1) {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const date = `${y}-${String(m).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
    if (date > end) break;
    if (date >= start) {
      out.push(date);
      m += step;
    } else {
      m += 1;
    }
    while (m > 12) { m -= 12; y += 1; }
  }
  return out;
}

const fyOf = (date: string) => {
  const [y, m] = date.split("-").map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
};

const PPF_YEARLY_CAP = Money.fromRupees("150000");

function Backfill(props: SchemeProps) {
  const { state, formAction, pending } = useScheme(backfillSchemeAction);
  const formActionKept = useKeptForm(formAction, state);
  const [key] = React.useState(newKey);
  const [tab, setTab] = React.useState<"generate" | "paste">("generate");
  const [rows, setRows] = React.useState<DraftRow[]>([]);
  const [gen, setGen] = React.useState({ start: "", end: props.today, day: "5", amount: "", employee: "", employer: "", voluntary: "", frequency: (props.sip?.frequency ?? "MONTHLY") as Frequency });
  const [csv, setCsv] = React.useState("");
  const [csvErrors, setCsvErrors] = React.useState<readonly { line: number; message: string }[]>([]);
  const epf = props.kind === "EPF";

  const generate = () => {
    if (!gen.start || !gen.end || gen.end < gen.start) return;
    const day = Math.min(31, Math.max(1, Number(gen.day) || 1));
    setRows(monthly(gen.start, gen.end, day, FREQUENCIES.find((f) => f.value === gen.frequency)?.step ?? 1).map((on) => ({ key: newKey(), on, amount: epf ? "" : gen.amount, employee: gen.employee, employer: gen.employer, voluntary: gen.voluntary, units: "", nav: "", npsScheme: undefined })));
  };
  const parse = () => {
    const parsed = parseSchemeCsv(csv, props.kind);
    setCsvErrors(parsed.errors);
    setRows(parsed.rows.map((row) => ({ ...row, key: newKey() })));
  };
  const update = (k: string, field: keyof SchemeRowInput, value: string) => setRows((all) => all.map((row) => (row.key === k ? { ...row, [field]: value } : row)));
  // Money arithmetic, never JS floats (RULES money precision; audit D).
  const total = (row: DraftRow) => Money.total((epf ? [row.employee, row.employer, row.voluntary] : [row.amount]).map(draftMoney));
  const byYear = new Map<string, Money>();
  for (const row of rows) byYear.set(fyOf(row.on), (byYear.get(fyOf(row.on)) ?? Money.zero()).plus(total(row)));
  const overCap = props.kind === "PPF" ? [...byYear.entries()].filter(([, v]) => v.isGreaterThan(PPF_YEARLY_CAP)) : [];
  const payload = JSON.stringify(rows.map((row) => ({ on: row.on, amount: row.amount, employee: row.employee, employer: row.employer, voluntary: row.voluntary, units: row.units, nav: row.nav, npsScheme: row.npsScheme })));

  return (
    <div className={styles.body}>
      <SegmentedControl
        aria-label="Backfill source"
        options={[{ value: "generate", label: "Generate" }, { value: "paste", label: "Paste / CSV" }]}
        value={tab}
        onValueChange={(v) => setTab(v as "generate" | "paste")}
      />
      {tab === "generate" ? (
        <div className={`${styles.body} ${styles.flush}`}>
          <div className={styles.grid3}>
            <Field name="bfStart" label="From">{(p) => <Input {...p} type="date" max={props.today} value={gen.start} onChange={(e) => setGen({ ...gen, start: e.target.value })} />}</Field>
            <Field name="bfEnd" label="To">{(p) => <Input {...p} type="date" max={props.today} value={gen.end} onChange={(e) => setGen({ ...gen, end: e.target.value })} />}</Field>
            <Field name="bfDay" label="Day">{(p) => <Input {...p} type="number" min={1} max={31} value={gen.day} onChange={(e) => setGen({ ...gen, day: e.target.value })} />}</Field>
          </div>
          <Field name="bfFrequency" label="How often">
            {(p) => <Dropdown {...p} name="bfFrequency" value={gen.frequency} onValueChange={(v) => setGen({ ...gen, frequency: v as Frequency })} options={FREQUENCIES.map(({ value, label }) => ({ value, label }))} />}
          </Field>
          {epf ? (
            <div className={styles.grid3}>
              <Field name="bfE" label="Employee">{(p) => <Input {...p} inputMode="decimal" value={gen.employee} onChange={(e) => setGen({ ...gen, employee: e.target.value })} />}</Field>
              <Field name="bfR" label="Employer">{(p) => <Input {...p} inputMode="decimal" value={gen.employer} onChange={(e) => setGen({ ...gen, employer: e.target.value })} />}</Field>
              <Field name="bfV" label="VPF">{(p) => <Input {...p} inputMode="decimal" value={gen.voluntary} onChange={(e) => setGen({ ...gen, voluntary: e.target.value })} />}</Field>
            </div>
          ) : (
            <Field name="bfAmount" label="Monthly amount (₹)">{(p) => <Input {...p} inputMode="decimal" value={gen.amount} onChange={(e) => setGen({ ...gen, amount: e.target.value })} />}</Field>
          )}
          <div><Button type="button" variant="outline" size="sm" onClick={generate}>Generate schedule</Button></div>
        </div>
      ) : (
        <div className={`${styles.body} ${styles.flush}`}>
          <label className={styles.legend} htmlFor="bf-csv">
            {epf ? "date, employee, employer, vpf" : props.kind === "NPS" ? "date, amount[, units, nav, scheme]" : "date, amount"} — one per line
          </label>
          <textarea id="bf-csv" className={styles.textarea} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={epf ? "2024-04-01,1800,550,0" : "2024-04-05,5000"} />
          <div><Button type="button" variant="outline" size="sm" onClick={parse}>Read rows</Button></div>
          {csvErrors.length > 0 && (
            <ul className={styles.error} role="alert">{csvErrors.map((e) => <li key={e.line}>Line {e.line}: {e.message}</li>)}</ul>
          )}
        </div>
      )}

      {rows.length > 0 && (
        <form {...formActionKept} className={`${styles.body} ${styles.flush}`} aria-busy={pending || undefined}>
          <input type="hidden" name="accountId" value={props.accountId} />
          <input type="hidden" name="requestKey" value={key} />
          <input type="hidden" name="source" value={tab === "paste" ? "IMPORT" : "BACKFILL"} />
          <input type="hidden" name="rows" value={payload} />
          <div className={styles.draftScroll}>
            <Table className={styles.draftTable} aria-label="Rows to save; edit before saving">
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  {epf ? (<><TableHead>Emp.</TableHead><TableHead>Empr.</TableHead><TableHead>VPF</TableHead></>) : <TableHead>Amount</TableHead>}
                  {props.kind === "NPS" && (<><TableHead>Units</TableHead><TableHead>NAV</TableHead></>)}
                  <TableHead><span className={styles.srOnly}>Remove</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row, i) => (
                  <TableRow key={row.key}>
                    <TableCell><Input type="date" aria-label={`Row ${i + 1} date`} max={props.today} value={row.on} onChange={(e) => update(row.key, "on", e.target.value)} /></TableCell>
                    {(epf ? (["employee", "employer", "voluntary"] as const) : (["amount"] as const)).map((f) => (
                      <TableCell key={f}><Input inputMode="decimal" aria-label={`Row ${i + 1} ${f}`} value={row[f]} onChange={(e) => update(row.key, f, e.target.value)} /></TableCell>
                    ))}
                    {props.kind === "NPS" && (["units", "nav"] as const).map((f) => (
                      <TableCell key={f}><Input inputMode="decimal" aria-label={`Row ${i + 1} ${f}`} value={row[f]} onChange={(e) => update(row.key, f, e.target.value)} /></TableCell>
                    ))}
                    <TableCell><Button type="button" size="sm" variant="ghost" aria-label={`Remove row ${i + 1}`} onClick={() => setRows((all) => all.filter((r) => r.key !== row.key))}>✕</Button></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <dl className={styles.breakdown}>
            {[...byYear.entries()].sort().map(([fy, v]) => (
              <React.Fragment key={fy}><dt>{fy}</dt><dd>{rupee(v)}</dd></React.Fragment>
            ))}
            <dt className={styles.total}>Total ({rows.length} rows)</dt>
            <dd className={styles.total}>{rupee(Money.total([...byYear.values()]))}</dd>
          </dl>
          {overCap.length > 0 && <p className={styles.error} role="alert">Over the ₹1,50,000 PPF limit in {overCap.map(([fy]) => fy).join(", ")}. The save will be refused.</p>}
          <PaidFrom accounts={props.accounts} failed={props.accountsFailed} />
          <Outcome state={state} />
          <div className={styles.footer}>
            <Button type="submit" loading={pending} disabled={state?.ok || overCap.length > 0}>Save {rows.length} rows</Button>
          </div>
        </form>
      )}
    </div>
  );
}

/*
 * Inline sections for /deposits/[depositId] (audit D): the same workflows the row
 * sheets host, laid out on the page. Editing a row still opens the Add-entry sheet.
 */

/** Contributions tab: the payment history with edit, skip and confirmed remove. */
export function SchemeHistoryPanel(props: SchemeProps) {
  const [editing, setEditing] = React.useState<SchemeRowView | null>(null);
  return (
    <>
      <History {...props} onEdit={setEditing} />
      <Sheet open={editing !== null} onClose={() => setEditing(null)} eyebrow={editing ? `Edit ${dayLabel(editing.on)}` : "Edit"} title={props.name}>
        {editing && <AddForm key={editing.id ?? editing.on} {...props} editing={editing} />}
      </Sheet>
    </>
  );
}

/** Rates tab: rate history per financial year and, for PPF/EPF, the official rates. */
export function SchemeRatesPanel(props: SchemeProps) {
  if (!props.rates) return <p className={styles.empty}>This scheme is priced from a NAV, so it has no yearly rate.</p>;
  return (
    <div className={styles.body}>
      <RatesTable accountId={props.accountId} rates={props.rates} rows={props.rows} />
      {props.officialRates !== undefined && (props.kind === "PPF" || props.kind === "EPF") && (
        <OfficialRates rates={props.officialRates} defaultScheme={props.kind} />
      )}
    </div>
  );
}

/** Plan tab (NPS): investment plan and the Tier I / II split. */
export function SchemePlanPanel(props: SchemeProps) {
  return (
    <div className={styles.body}>
      {props.npsPlan && (
        <>
          <p className={styles.lede}>{props.npsPlan.choice ? NPS_CHOICE_LABEL[props.npsPlan.choice] : "No investment choice entered yet."}</p>
          <FormModal label="Edit plan" title="Investment plan"><NpsPlanForm accountId={props.accountId} plan={props.npsPlan} /></FormModal>
        </>
      )}
      {props.npsSplit && <FormModal label="Tier I / II split" title="Tier I / II split"><SplitForm accountId={props.accountId} split={props.npsSplit} /></FormModal>}
      {!props.npsPlan && !props.npsSplit && <p className={styles.empty}>No plan settings for this account.</p>}
    </div>
  );
}
