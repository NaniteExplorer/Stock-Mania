"use client";

import * as React from "react";
import { WalletSettingsLink } from "./wallet-settings-link";
import Link from "next/link";
import { X } from "lucide-react";
import { rupee } from "@/core/format";
import { Money } from "@/core/money";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dropdown } from "@/components/ui/dropdown";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { previewClosure, type ClosureTerms } from "@/domain/deposit-closure-preview";
import type { DepositActions, DepositStatus } from "@/domain/deposit-events";
import {
  closeDepositEarlyAction,
  markDepositMaturedAction,
  markRdInstalmentMissedAction,
  payRdInstalmentsAction,
  deleteDepositAction,
  editDepositAction,
  removeRdInstalmentRecordAction,
  renewDepositAction,
  type DepositActionState,
} from "./actions";
import type { FundingAccount } from "./add-deposit-form";
import styles from "@/ui/deposits/deposit-lifecycle.module.css";
import { useInRowMenu, useRowMenuItem } from "./row-menu";
import { dayLabel } from "./format";

import { useKeptForm } from "@/ui/use-kept-form";
/**
 * Lifecycle actions for one FD/RD row (deposits redesign slice 2).
 *
 * Only the actions valid for the deposit's kind, date and derived status are
 * shown (`availableDepositActions`). Each opens a native `<dialog>` sheet (focus
 * trap, Esc closes) with a server-action form; the close-early sheet shows a live
 * breakdown computed by the same domain arithmetic the server books.
 */
export interface LifecycleProps {
  readonly accountId: string;
  readonly name: string;
  readonly status: DepositStatus;
  readonly actions: DepositActions;
  readonly terms: ClosureTerms;
  readonly maturesOn: string;
  /** Formatted maturity value, for the matured / renew sheets. */
  readonly maturityValue: string;
  readonly accounts: readonly FundingAccount[];
  readonly accountsFailed: boolean;
  readonly today: string;
  /** RD (slice 2b): every due instalment and its state, oldest first. */
  readonly instalments?: readonly InstalmentRow[];
}

export interface InstalmentRow {
  readonly n: number;
  readonly dueOn: string;
  /** auto = counted by auto-debit, recorded = PAID event, missed, due = unpaid (auto-debit off). */
  readonly state: "auto" | "recorded" | "missed" | "due";
}

const STATUS: Record<DepositStatus, { label: string; tone: StatusTone }> = {
  ACTIVE: { label: "Active", tone: "neutral" },
  MATURITY_DUE: { label: "Maturity due", tone: "info" },
  MATURED: { label: "Matured", tone: "accent" },
  CLOSED: { label: "Closed early", tone: "neutral" },
  RENEWED: { label: "Renewed", tone: "accent" },
};

type SheetKind = "close" | "mature" | "renew" | "pay" | "miss" | "instalments" | "entry" | null;

export function DepositStatusBadge({ status }: { status: DepositStatus }) {
  const s = STATUS[status];
  return <StatusBadge tone={s.tone} className={styles.status}>{s.label}</StatusBadge>;
}

export default function DepositLifecycle(props: LifecycleProps) {
  const [open, setOpen] = React.useState<SheetKind>(null);
  const { actions } = props;

  const rdOpen = props.terms.kind === "RECURRING_DEPOSIT" && (props.status === "ACTIVE" || props.status === "MATURITY_DUE");
  const nextEntry = rdOpen ? nextUnrecorded(props) : null;
  const payLabel = actions.overdue.length > 1 ? `Pay ${actions.overdue.length} instalments` : `Pay instalment ${actions.nextInstalment}`;
  // One primary per row (2026-12-22, owner: CRED-style rows); everything else goes in the row's "⋯" menu.
  const primary: { sheet: Exclude<SheetKind, null>; label: string } | null =
    nextEntry !== null ? { sheet: "entry", label: "Add entry" }
    : actions.nextInstalment !== null ? { sheet: "pay", label: payLabel }
    : actions.markMatured ? { sheet: "mature", label: "Mark matured" }
    : actions.renew ? { sheet: "renew", label: "Renew" }
    : null;
  const item = (sheet: Exclude<SheetKind, null>, label: string, order: number, show: boolean) =>
    show && primary?.sheet !== sheet ? { label, order, onSelect: () => setOpen(sheet) } : null;
  useRowMenuItem("lc-pay", item("pay", payLabel, 10, actions.nextInstalment !== null));
  useRowMenuItem("lc-miss", item("miss", "Mark missed", 15, actions.nextInstalment !== null));
  useRowMenuItem("lc-payments", item("instalments", "Payments", 20, (props.instalments?.length ?? 0) > 0));
  useRowMenuItem("lc-mature", item("mature", "Mark matured", 30, actions.markMatured));
  useRowMenuItem("lc-renew", item("renew", "Renew", 35, actions.renew));
  useRowMenuItem("lc-close", item("close", "Close early", 40, actions.closeEarly));

  return (
    <div className={styles.actions}>
      {actions.overdue.length > 0 && (
        <span className={styles.overdue} aria-label={`${actions.overdue.length} instalments overdue`}>
          {actions.overdue.length} overdue
        </span>
      )}
      {primary && <Button size="sm" variant="outline" onClick={() => setOpen(primary.sheet)}>{primary.label}</Button>}

      <Sheet open={open === "close"} onClose={() => setOpen(null)} eyebrow="Close early" title={props.name}>
        <CloseEarlyForm {...props} />
      </Sheet>
      <Sheet open={open === "mature"} onClose={() => setOpen(null)} eyebrow="Mark matured" title={props.name}>
        <MatureForm {...props} />
      </Sheet>
      <Sheet open={open === "renew"} onClose={() => setOpen(null)} eyebrow="Renew" title={props.name}>
        <RenewForm {...props} />
      </Sheet>
      <Sheet open={open === "pay"} onClose={() => setOpen(null)} eyebrow={actions.overdue.length > 1 ? `${actions.overdue.length} overdue instalments` : `Instalment ${actions.nextInstalment ?? ""}`} title={props.name}>
        <PayManyForm {...props} />
      </Sheet>
      <Sheet open={open === "entry"} onClose={() => setOpen(null)} eyebrow={`Add entry · instalment ${nextEntry ?? ""}`} title={props.name}>
        {nextEntry !== null && <AddEntryForm {...props} instalmentNo={nextEntry} />}
      </Sheet>
      <Sheet open={open === "instalments"} onClose={() => setOpen(null)} eyebrow="Payments" title={props.name}>
        <InstalmentList {...props} />
      </Sheet>
      <Sheet open={open === "miss"} onClose={() => setOpen(null)} eyebrow={`Instalment ${actions.nextInstalment ?? ""}`} title={props.name}>
        <MissForm {...props} onCancel={() => setOpen(null)} />
      </Sheet>
    </div>
  );
}

export function Sheet({ open, onClose, eyebrow, title, children }: { open: boolean; onClose: () => void; eyebrow: string; title: string; children: React.ReactNode }) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  React.useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    if (!open && node.open) node.close();
  }, [open]);
  // The dialog also fires "close" when `open` turns false. Reporting that would undo the
  // switch when one sheet hands over to another, so only a dismissal by the user counts.
  return (
    <dialog ref={dialog} className={styles.sheet} aria-labelledby={titleId} onClose={() => { if (open) onClose(); }}>
      {open && (
        <div className={styles.body}>
          <div className={styles.head}>
            <div>
              <p className={styles.eyebrow}>{eyebrow}</p>
              <h2 id={titleId} className={styles.title}>{title}</h2>
            </div>
            <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose}><X aria-hidden="true" /></Button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}

function useLifecycle(action: (prev: DepositActionState | null, data: FormData) => Promise<DepositActionState>) {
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

function AccountSelect({ name, label, accounts, failed, error }: { name: string; label: string; accounts: readonly FundingAccount[]; failed: boolean; error?: string }) {
  if (failed) return <p className={styles.error} role="alert">Your accounts could not be loaded, so there is nowhere to book the money. Reload the page to try again.</p>;
  if (accounts.length === 0) {
    return <p className={styles.empty}>No open bank, cash or wallet account to use. <Link href="/accounts">Add one in Accounts</Link> first.</p>;
  }
  return (
    <Field name={name} label={label} required error={error}>
      {(p) => (
        <Dropdown {...p} name={name} defaultValue={accounts[0]?.id} options={accounts.map((account) => ({ value: account.id, label: account.label }))} />
      )}
    </Field>
  );
}

const money = (value: Money) => rupee(value);

function CloseEarlyForm(props: LifecycleProps) {
  const { state, formAction, pending, error } = useLifecycle(closeDepositEarlyAction);
  const formActionKept = useKeptForm(formAction, state);
  const contracted = Number(props.terms.rate).toString();
  const [closedOn, setClosedOn] = React.useState(props.today < props.maturesOn ? props.today : props.terms.openedOn);
  const [held, setHeld] = React.useState(contracted);
  const [penalty, setPenalty] = React.useState(props.terms.penalty === null ? "1" : Number(props.terms.penalty).toString());
  const breakdown = previewClosure(props.terms, { closedOn, heldPeriodRate: held, penalty });
  const noAccounts = props.accountsFailed || props.accounts.length === 0;

  return (
    <form {...formActionKept} className={styles.body} aria-busy={pending || undefined}>
      <input type="hidden" name="accountId" value={props.accountId} />
      <p className={styles.lede}>
        Banks recompute the interest at a lower rate: the card rate for the time you actually held it (if lower than yours), minus the penalty.
      </p>
      <Field name="closedOn" label="Closure date" required error={error("closedOn")}>
        {(p) => <Input {...p} type="date" name="closedOn" value={closedOn} min={props.terms.openedOn} max={props.maturesOn} onChange={(e) => setClosedOn(e.target.value)} />}
      </Field>
      <Field name="heldPeriodRate" label="Card rate for the period held (%)" hint={`Your bank's rate for a deposit of the length you held it. Unknown? Leave it at your rate (${contracted}%).`} error={error("heldPeriodRate")}>
        {(p) => <Input {...p} name="heldPeriodRate" inputMode="decimal" value={held} onChange={(e) => setHeld(e.target.value)} />}
      </Field>
      <Field name="penalty" label="Penalty (%)" hint="Taken off the rate, not charged as a fee. Most banks: 0.5–1%." error={error("penalty")}>
        {(p) => <Input {...p} name="penalty" inputMode="decimal" value={penalty} onChange={(e) => setPenalty(e.target.value)} />}
      </Field>

      <div aria-live="polite">
        {breakdown ? (
          <dl className={styles.breakdown} aria-label="What closing pays">
            <dt>{props.terms.kind === "RECURRING_DEPOSIT" ? "Paid in" : "Principal"}</dt><dd>{money(breakdown.principal)}</dd>
            <dt>Interest earned at {breakdown.effectiveRate.percent.toFixed(2)}%</dt><dd>{money(breakdown.interestEarned)}</dd>
            <dt>Penalty impact (interest lost)</dt><dd>−{money(breakdown.penaltyImpact)}</dd>
            {breakdown.alreadyPaidOut.isPositive && (<><dt>Interest already paid out</dt><dd>{money(breakdown.alreadyPaidOut)}</dd></>)}
            {breakdown.clawback.isPositive && (<><dt>Clawed back from principal</dt><dd>−{money(breakdown.clawback)}</dd></>)}
            <dt className={styles.total}>You receive</dt><dd className={styles.total}>{money(breakdown.proceeds)}</dd>
          </dl>
        ) : (
          <p className={styles.empty}>Enter a closure date between {dayLabel(props.terms.openedOn)} and the day before {dayLabel(props.maturesOn)}, and rates like 6.5, to see what you would receive.</p>
        )}
      </div>

      <AccountSelect name="destinationAccountId" label="Pay proceeds into" accounts={props.accounts} failed={props.accountsFailed} error={error("destinationAccountId")} />
      <Outcome state={state} />
      <div className={styles.footer}>
        <Button type="submit" loading={pending} disabled={!breakdown || noAccounts || state?.ok}>Confirm closure</Button>
      </div>
    </form>
  );
}

function MatureForm(props: LifecycleProps) {
  const { state, formAction, pending, error } = useLifecycle(markDepositMaturedAction);
  const formActionKept = useKeptForm(formAction, state);
  return (
    <form {...formActionKept} className={styles.body} aria-busy={pending || undefined}>
      <input type="hidden" name="accountId" value={props.accountId} />
      <dl className={styles.breakdown}>
        <dt>Matured on</dt><dd>{dayLabel(props.maturesOn)}</dd>
        <dt className={styles.total}>Maturity value</dt><dd className={styles.total}>{props.maturityValue}</dd>
      </dl>
      <Field name="maturedOn" label="Money received on" hint="Leave blank if it arrived on the maturity date." error={error("maturedOn")}>
        {(p) => <Input {...p} type="date" name="maturedOn" min={props.maturesOn} />}
      </Field>
      <AccountSelect name="destinationAccountId" label="Paid into" accounts={props.accounts} failed={props.accountsFailed} error={error("destinationAccountId")} />
      <Outcome state={state} />
      <div className={styles.footer}>
        <Button type="submit" loading={pending} disabled={props.accountsFailed || props.accounts.length === 0 || state?.ok}>Confirm maturity</Button>
      </div>
    </form>
  );
}

function RenewForm(props: LifecycleProps) {
  const { state, formAction, pending, error } = useLifecycle(renewDepositAction);
  const formActionKept = useKeptForm(formAction, state);
  const [rollover, setRollover] = React.useState<"PRINCIPAL" | "PRINCIPAL_AND_INTEREST">("PRINCIPAL_AND_INTEREST");
  return (
    <form {...formActionKept} className={styles.body} aria-busy={pending || undefined}>
      <input type="hidden" name="accountId" value={props.accountId} />
      <p className={styles.lede}>Closes this FD at maturity ({props.maturityValue}) and opens a new one on {dayLabel(props.maturesOn)}, funded from it.</p>
      <fieldset className={styles.toggles}>
        <legend className={styles.legend}>Roll over</legend>
        {(["PRINCIPAL_AND_INTEREST", "PRINCIPAL"] as const).map((value) => (
          <label key={value} className={styles.toggle}>
            <input className={styles.srOnly} type="radio" name="rollover" value={value} checked={rollover === value} onChange={() => setRollover(value)} />
            {value === "PRINCIPAL" ? "Principal only" : "Principal + interest"}
          </label>
        ))}
      </fieldset>
      {rollover === "PRINCIPAL" && (
        <AccountSelect name="interestAccountId" label="Pay the interest into" accounts={props.accounts} failed={props.accountsFailed} error={error("interestAccountId")} />
      )}
      <Field name="rate" label="New rate (%)" required error={error("rate")}>
        {(p) => <Input {...p} name="rate" inputMode="decimal" defaultValue={Number(props.terms.rate).toString()} />}
      </Field>
      <Field name="newMaturesOn" label="New maturity date" required error={error("newMaturesOn")}>
        {(p) => <Input {...p} type="date" name="newMaturesOn" min={props.maturesOn} />}
      </Field>
      <Field name="name" label="Name for the new FD" hint="Optional." error={error("name")}>
        {(p) => <Input {...p} name="name" maxLength={120} />}
      </Field>
      <Outcome state={state} />
      <div className={styles.footer}>
        <Button type="submit" loading={pending} disabled={state?.ok}>Confirm renewal</Button>
      </div>
    </form>
  );
}

function PayManyForm(props: LifecycleProps) {
  const { state, formAction, pending, error } = useLifecycle(payRdInstalmentsAction);
  const formActionKept = useKeptForm(formAction, state);
  const terms = props.terms.kind === "RECURRING_DEPOSIT" ? props.terms : null;
  const amount = terms ? Money.fromMinor(BigInt(terms.instalmentMinor)) : null;
  const dueOn = (n: number) => {
    if (!terms) return "";
    const [y, m, d] = terms.openedOn.split("-").map(Number);
    const total = y * 12 + (m - 1) + (n - 1);
    const year = Math.floor(total / 12);
    const month = (total % 12) + 1;
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
  };
  const [ticked, setTicked] = React.useState<ReadonlySet<number>>(() => new Set(props.actions.overdue));
  const toggle = (n: number) =>
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });
  return (
    <form {...formActionKept} className={styles.body} aria-busy={pending || undefined}>
      <input type="hidden" name="accountId" value={props.accountId} />
      <p className={styles.lede}>
        An instalment counts only once it is recorded here. Untick any you did not pay, and set the date each one actually left your account.
      </p>
      <fieldset className={styles.instalments}>
        <legend className={styles.legend}>Overdue instalments</legend>
        <Checkbox
          label={`Select all (${props.actions.overdue.length})`}
          checked={ticked.size === props.actions.overdue.length}
          indeterminate={ticked.size > 0 && ticked.size < props.actions.overdue.length}
          onChange={(e) => setTicked(e.target.checked ? new Set(props.actions.overdue) : new Set())}
        />
        {props.actions.overdue.map((n) => (
          <div key={n} className={styles.instalmentRow}>
            <Checkbox name="instalment" value={n} checked={ticked.has(n)} onChange={() => toggle(n)} label={`No. ${n}`} />
            <Input
              type="date"
              name={`paidOn_${n}`}
              aria-label={`Instalment ${n} paid on`}
              defaultValue={dueOn(n)}
              max={props.today}
              disabled={!ticked.has(n)}
              aria-invalid={error(`paidOn_${n}`) ? true : undefined}
            />
          </div>
        ))}
      </fieldset>
      {amount && (
        <dl className={styles.breakdown}>
          <dt className={styles.total}>Total ({ticked.size} × {money(amount)})</dt>
          <dd className={styles.total}>{money(amount.times(ticked.size))}</dd>
        </dl>
      )}
      <AccountSelect name="fromAccountId" label="Paid from" accounts={props.accounts} failed={props.accountsFailed} error={error("fromAccountId")} />
      <Outcome state={state} />
      <div className={styles.footer}>
        <Button type="submit" loading={pending} disabled={ticked.size === 0 || props.accountsFailed || props.accounts.length === 0 || state?.ok}>
          Record {ticked.size} payment{ticked.size === 1 ? "" : "s"}
        </Button>
      </div>
    </form>
  );
}

/** The lowest instalment number with no recorded payment and no missed mark. */
function nextUnrecorded(props: LifecycleProps): number | null {
  if (props.terms.kind !== "RECURRING_DEPOSIT") return null;
  const taken = new Set<number>([...(props.terms.paid ?? []), ...props.terms.missed]);
  for (const row of props.instalments ?? []) if (row.state === "recorded" || row.state === "missed") taken.add(row.n);
  for (let n = 1; n <= props.terms.months; n += 1) if (!taken.has(n)) return n;
  return null;
}

/** Record one RD instalment on any date up to today; same atomic path as bulk Pay. */
function AddEntryForm(props: LifecycleProps & { instalmentNo: number }) {
  const { state, formAction, pending, error } = useLifecycle(payRdInstalmentsAction);
  const formActionKept = useKeptForm(formAction, state);
  const terms = props.terms.kind === "RECURRING_DEPOSIT" ? props.terms : null;
  const amount = terms ? Money.fromMinor(BigInt(terms.instalmentMinor)) : null;
  const n = props.instalmentNo;
  return (
    <form {...formActionKept} className={styles.body} aria-busy={pending || undefined}>
      <input type="hidden" name="accountId" value={props.accountId} />
      <input type="hidden" name="instalment" value={n} />
      <p className={styles.lede}>
        Records instalment {n}{amount ? ` of ${money(amount)}` : ""} as paid — recorded, not assumed. Pick the date it actually left your account: any date from opening to today, early or late.
      </p>
      {props.instalments?.find((row) => row.n === n)?.state === "auto" && (
        <p className={styles.lede} role="note">
          Auto-debit already counts this month as paid. Saving records the real payment from your account in its place; it is not an extra instalment.
        </p>
      )}
      <Field name={`paidOn_${n}`} label="Paid on" required error={error(`paidOn_${n}`)}>
        {(p) => <Input {...p} type="date" name={`paidOn_${n}`} min={terms?.openedOn} max={props.today} defaultValue={props.today} />}
      </Field>
      <AccountSelect name="fromAccountId" label="Paid from" accounts={props.accounts} failed={props.accountsFailed} error={error("fromAccountId")} />
      <Outcome state={state} />
      <div className={styles.footer}>
        <Button type="submit" loading={pending} disabled={props.accountsFailed || props.accounts.length === 0 || state?.ok}>Record instalment {n}</Button>
      </div>
    </form>
  );
}

const STATE_LABEL: Record<InstalmentRow["state"], string> = { auto: "Paid · auto · assumed", recorded: "Paid · recorded", missed: "Missed", due: "Unpaid" };

/** Every due instalment with its state; per row Mark missed or Remove (slice 2b). */
function InstalmentList(props: LifecycleProps) {
  const rows = props.instalments ?? [];
  const amount = props.terms.kind === "RECURRING_DEPOSIT" ? money(Money.fromMinor(BigInt(props.terms.instalmentMinor))) : "";
  return (
    <div className={styles.body}>
      <p className={styles.lede}>
        Removing a recorded payment posts a reversing entry — nothing is erased. Removing a missed mark makes the instalment count again{props.status === "ACTIVE" || props.status === "MATURITY_DUE" ? "" : " (not possible once the RD has ended)"}.
      </p>
      <ul className={styles.instalmentList} aria-label="Due instalments">
        {rows.map((row) => (
          <li key={row.n} className={styles.instalmentRow}>
            <span className={styles.instalmentMeta}>
              <strong>No. {row.n}</strong> · {dayLabel(row.dueOn)} · {amount}
              <span className={row.state === "missed" || row.state === "due" ? styles.overdue : styles.stateTag}>{STATE_LABEL[row.state]}</span>
            </span>
            <InstalmentRowAction accountId={props.accountId} row={row} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function InstalmentRowAction({ accountId, row }: { accountId: string; row: InstalmentRow }) {
  const remove = row.state === "recorded" || row.state === "missed";
  const { state, formAction, pending } = useLifecycle(remove ? removeRdInstalmentRecordAction : markRdInstalmentMissedAction);
  const formActionKept = useKeptForm(formAction, state);
  return (
    <form {...formActionKept} className={styles.rowAction} aria-busy={pending || undefined}>
      <input type="hidden" name="accountId" value={accountId} />
      <input type="hidden" name="instalmentNo" value={row.n} />
      <Button type="submit" size="sm" variant="ghost" loading={pending} disabled={state?.ok}
        aria-label={remove ? `Remove instalment ${row.n} ${row.state === "missed" ? "missed mark" : "payment"}` : `Mark instalment ${row.n} missed`}>
        {remove ? "Remove" : "Mark missed"}
      </Button>
      <Outcome state={state} />
    </form>
  );
}

/** Edit action for a deposit row: safe metadata and terms (slice 2b). */
export interface EditableDeposit {
  readonly accountId: string;
  readonly name: string;
  readonly institution: string | null;
  readonly kind: string;
  /** Percent string (FD/RD/PPF); "" = PPF using the shared yearly rates. */
  readonly rate: string | null;
  /** PPF without its own rate: the shared rate, shown as a placeholder only. */
  readonly ratePlaceholder?: string;
  readonly maturesOn: string | null;
  readonly openedOn: string;
  readonly months: number | null;
  readonly autoDebit: boolean | null;
  /** RD: the linked Wallet account's name, or null when none is linked. */
  readonly walletAccountName?: string | null;
  readonly ended: boolean;
}

export function EditDepositButton({ deposit }: { deposit: EditableDeposit }) {
  const [open, setOpen] = React.useState(false);
  const inMenu = useInRowMenu();
  useRowMenuItem("edit", { label: "Edit", order: 80, onSelect: () => setOpen(true) });
  return (
    <>
      {!inMenu && <Button size="sm" variant="ghost" onClick={() => setOpen(true)} aria-haspopup="dialog">Edit</Button>}
      <Sheet open={open} onClose={() => setOpen(false)} eyebrow="Edit deposit" title={deposit.name}>
        <EditForm deposit={deposit} />
      </Sheet>
    </>
  );
}

function EditForm({ deposit }: { deposit: EditableDeposit }) {
  const { state, formAction, pending, error } = useLifecycle(editDepositAction);
  const formActionKept = useKeptForm(formAction, state);
  const termsLocked = deposit.ended;
  return (
    <form {...formActionKept} className={styles.body} aria-busy={pending || undefined}>
      <input type="hidden" name="accountId" value={deposit.accountId} />
      <p className={styles.lede}>
        Amounts and the opening date shape money already recorded, so they can&apos;t be edited here — delete and add the deposit again instead.
        {termsLocked ? " This deposit has ended; only its name and institution can change." : ""}
      </p>
      <Field name="name" label="Name" required error={error("name")}>
        {(p) => <Input {...p} name="name" defaultValue={deposit.name} maxLength={120} />}
      </Field>
      <Field name="institution" label="Bank or institution" error={error("institution")}>
        {(p) => <Input {...p} name="institution" defaultValue={deposit.institution ?? ""} maxLength={120} />}
      </Field>
      {deposit.rate !== null && !termsLocked && (
        <Field
          name="rate"
          label="Rate (% a year)"
          hint={deposit.kind === "PPF" && deposit.rate === "" ? "Each year uses its official rate (see Rates). This rate only covers years with no rate yet; blank keeps your shared rate." : undefined}
          error={error("rate")}
        >
          {(p) => <Input {...p} name="rate" inputMode="decimal" defaultValue={deposit.rate ?? ""} placeholder={deposit.ratePlaceholder} />}
        </Field>
      )}
      {deposit.kind === "FIXED_DEPOSIT" && !termsLocked && (
        <Field name="maturesOn" label="Maturity date" error={error("maturesOn")}>
          {(p) => <Input {...p} type="date" name="maturesOn" min={deposit.openedOn} defaultValue={deposit.maturesOn ?? ""} />}
        </Field>
      )}
      {deposit.kind === "RECURRING_DEPOSIT" && !termsLocked && (
        <>
          <Field name="months" label="Tenure (months)" error={error("months")}>
            {(p) => <Input {...p} name="months" inputMode="numeric" defaultValue={deposit.months ?? ""} />}
          </Field>
          <RdPaymentsChoice autoDebit={deposit.autoDebit ?? true} walletAccountName={deposit.walletAccountName ?? null} />
        </>
      )}
      <Outcome state={state} />
      <div className={styles.footer}>
        <Button type="submit" loading={pending} disabled={state?.ok}>Save changes</Button>
      </div>
    </form>
  );
}

/**
 * RD "Payments": Auto-debit | Manual | Wallet. Submits the same `autoDebit` field as
 * before (Wallet = off); Wallet only shows the linked account — linking lives in Settings.
 */
function RdPaymentsChoice({ autoDebit, walletAccountName }: { autoDebit: boolean; walletAccountName: string | null }) {
  const [mode, setMode] = React.useState(autoDebit ? "AUTO" : walletAccountName ? "WALLET" : "MANUAL");
  return (
    <div className={styles.body}>
      <input type="hidden" name="autoDebitShown" value="1" />
      {mode === "AUTO" && <input type="hidden" name="autoDebit" value="on" />}
      <span className={styles.lede}>Payments</span>
      <SegmentedControl
        aria-label="How RD instalments are counted"
        options={[{ value: "AUTO", label: "Auto-debit" }, { value: "MANUAL", label: "Manual" }, { value: "WALLET", label: "Wallet" }]}
        value={mode}
        onValueChange={setMode}
      />
      <p className={styles.lede}>
        {mode === "AUTO"
          ? "Every instalment up to today counts as paid unless marked missed."
          : mode === "WALLET"
            ? "Counts only instalments synced from your linked Wallet account. Each Wallet payment must equal the monthly instalment."
            : "Only instalments you record count; the rest show as overdue."}
      </p>
      {mode === "WALLET" && (
        <p className={styles.lede}>
          {walletAccountName ? `Linked to Wallet account: ${walletAccountName}` : <>Link a Wallet account in <WalletSettingsLink />.</>}
        </p>
      )}
    </div>
  );
}

/** What deleting a deposit removes, from `PreviewAccountReset` (slice 2b). */
export interface DeleteSummary {
  /** "2 imports · 14 entries", or null when there are none. */
  readonly imports: string | null;
  /** "Deposit terms · 3 lifecycle events", or null. */
  readonly depositRows: string | null;
  /** Mirror entries the delete posts, e.g. "₹10,000.00 returns to HDFC Savings" (D2b-1). */
  readonly reversals: readonly string[];
  /** Why it cannot be deleted, or null. */
  readonly refusal: string | null;
}

/** Delete action for any deposit row: a typed-name confirmation sheet. */
export function DeleteDeposit({ accountId, name, summary }: { accountId: string; name: string; summary: DeleteSummary | null }) {
  const [open, setOpen] = React.useState(false);
  const inMenu = useInRowMenu();
  useRowMenuItem("delete", { label: "Delete", order: 99, danger: true, onSelect: () => setOpen(true) });
  return (
    <>
      {!inMenu && <Button size="sm" variant="ghost" className={styles.danger} onClick={() => setOpen(true)} aria-haspopup="dialog">Delete</Button>}
      <Sheet open={open} onClose={() => setOpen(false)} eyebrow="Delete deposit" title={`Delete ${name}?`}>
        <DeleteForm accountId={accountId} name={name} summary={summary} onCancel={() => setOpen(false)} />
      </Sheet>
    </>
  );
}

function DeleteForm({ accountId, name, summary, onCancel }: { accountId: string; name: string; summary: DeleteSummary | null; onCancel: () => void }) {
  const { state, formAction, pending } = useLifecycle(deleteDepositAction);
  const formActionKept = useKeptForm(formAction, state);
  const [typed, setTyped] = React.useState("");
  const inputId = React.useId();
  const matches = typed.trim().length > 0 && typed.trim() === name.trim();
  if (!summary) {
    return <p className={styles.error} role="alert">What this deposit holds could not be read, so it cannot be deleted right now. Reload the page to try again.</p>;
  }
  return (
    <form {...formActionKept} className={styles.body} aria-busy={pending || undefined}>
      <input type="hidden" name="accountId" value={accountId} />
      <p className={styles.lede}>This is permanent. Going with it:</p>
      <ul className={styles.removes}>
        <li>The deposit account and its opening balance</li>
        {summary.depositRows && <li>{summary.depositRows}</li>}
        {summary.imports && <li>{summary.imports}</li>}
      </ul>
      {summary.reversals.length > 0 && (
        <>
          <p className={styles.lede}>Money it moved is put back with a reversal entry (your history keeps both):</p>
          <ul className={styles.removes}>
            {summary.reversals.map((line, index) => <li key={index}>{line}</li>)}
          </ul>
        </>
      )}
      {summary.refusal ? (
        <p className={styles.error} role="alert">{summary.refusal}</p>
      ) : (
        <>
          <label htmlFor={inputId} className={styles.legend}>Type {name} to confirm</label>
          <Input id={inputId} name="confirmName" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} autoFocus />
        </>
      )}
      <Outcome state={state} />
      <div className={styles.footer}>
        {!summary.refusal && (
          <Button type="submit" variant="destructive" loading={pending} disabled={!matches || state?.ok}>Delete deposit</Button>
        )}
        <Button type="button" variant="ghost" onClick={onCancel}>{state?.ok ? "Close" : "Cancel"}</Button>
      </div>
    </form>
  );
}

function MissForm(props: LifecycleProps & { onCancel: () => void }) {
  const { state, formAction, pending } = useLifecycle(markRdInstalmentMissedAction);
  const formActionKept = useKeptForm(formAction, state);
  return (
    <form {...formActionKept} className={styles.body} aria-busy={pending || undefined}>
      <input type="hidden" name="accountId" value={props.accountId} />
      <input type="hidden" name="instalmentNo" value={props.actions.nextInstalment ?? ""} />
      <p className={styles.lede}>A missed instalment earns nothing and lowers the maturity value. No money moves. Your bank may also charge a small default fee; record that as a normal expense.</p>
      <Outcome state={state} />
      <div className={styles.footer}>
        <Button type="submit" loading={pending} disabled={state?.ok}>Mark instalment {props.actions.nextInstalment} missed</Button>
        <Button type="button" variant="ghost" onClick={props.onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
