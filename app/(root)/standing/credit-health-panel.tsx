"use client";

/**
 * Credit health · supplementary — the sub-row under Debt and its panel (DESIGN §9f.3).
 * No gauge, no colour-coded glow, no percentile, no tier. The only raised element is
 * the "Add score" CTA. Late payments are shown, never scored (Q7).
 */
import * as React from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "../../../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "../../../components/ui/dialog";
import { Field } from "../../../components/ui/field";
import { InfoButton } from "../../../components/ui/info-button";
import { Input } from "../../../components/ui/input";
import { NativeSelect } from "../../../components/ui/native-select";
import { DatePicker } from "@/ui/date-picker";
import type { ActionState } from "@/ui/action-state";
import { addCreditEventAction, addCreditScoreAction, attestCreditListAction, removeCreditRecordAction } from "./credit-actions";
import type { CreditPanelModel } from "./credit-health-model";
import styles from "./credit-health.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
const PURPOSE = "Used only to work out your credit health in this app. No PAN or credit-report number is asked for or stored.";
const STATUS_TAG = { scored: "Scored", shown: "Shown, not scored", unknown: "Unknown", refused: "Refused" } as const;

function Status({ state }: { state: ActionState | null }) {
  return <p role="status" aria-live="polite" className={state ? (state.ok ? styles.ok : styles.error) : undefined}>{state?.message}</p>;
}

type Action = (prev: ActionState | null, form: FormData) => Promise<ActionState>;

/** A dialog wrapping one form; closes itself when the action reports success. */
function EntryDialog({ trigger, title, description, action, children }: {
  trigger: React.ReactNode; title: string; description: string; action: Action;
  children: (errors: Record<string, string[]>) => React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const [state, formAction, pending] = React.useActionState<ActionState | null, FormData>(action, null);
  const formActionKept = useKeptForm(formAction, state);
  const last = React.useRef<ActionState | null>(null);
  React.useEffect(() => {
    if (state && state !== last.current && state.ok) setOpen(false);
    last.current = state;
  }, [state]);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild>{trigger}</DialogTrigger>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <form {...formActionKept} className={styles.form}>
        {children(state?.fieldErrors ?? {})}
        <p className={styles.purpose}>{PURPOSE}</p>
        <div className={styles.formActions}>
          <Button type="submit" loading={pending} disabled={pending}>Save</Button>
          <Status state={state} />
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

function ScoreDialog({ raised }: { raised: boolean }) {
  return <EntryDialog
    trigger={<Button className={raised ? styles.cta : undefined} variant={raised ? "default" : "outline"} size="sm">Add score</Button>}
    title="Add a bureau score"
    description="Copy it from your bureau or bank app. Each bureau is kept separately and never averaged."
    action={addCreditScoreAction}>
    {(e) => <>
      <Field name="bureau" label="Bureau" required error={e.bureau?.[0]}>{(p) => <NativeSelect {...p} name="bureau" defaultValue="CIBIL" required>
        <option value="CIBIL">CIBIL</option><option value="EXPERIAN">Experian</option><option value="EQUIFAX">Equifax</option><option value="CRIF">CRIF High Mark</option>
      </NativeSelect>}</Field>
      <Field name="score" label="Score" hint="300 to 900" required error={e.score?.[0]}>{(p) => <Input {...p} name="score" inputMode="numeric" required />}</Field>
      <Field name="asOf" label="As of" required error={e.asOf?.[0]}>{(p) => <DatePicker {...p} name="asOf" required />}</Field>
      <Field name="sourceNote" label="Source" hint="Where you saw it, e.g. “bank app”" required error={e.sourceNote?.[0]}>{(p) => <Input {...p} name="sourceNote" maxLength={120} required />}</Field>
    </>}
  </EntryDialog>;
}

function EventDialog({ kind }: { kind: "HARD_ENQUIRY" | "LATE_PAYMENT" }) {
  const noun = kind === "HARD_ENQUIRY" ? "enquiry" : "late payment";
  return <EntryDialog
    trigger={<Button variant="outline" size="sm">Add {noun}</Button>}
    title={`Add a ${noun}`}
    description={kind === "HARD_ENQUIRY" ? "A lender checked your report for a credit application. Shown, not scored." : "A payment that reached a lender after its due date. Shown, not scored."}
    action={addCreditEventAction}>
    {(e) => <>
      <input type="hidden" name="kind" value={kind} />
      <Field name="occurredOn" label="Date" required error={e.occurredOn?.[0]}>{(p) => <DatePicker {...p} name="occurredOn" required />}</Field>
      <Field name="lender" label="Lender" error={e.lender?.[0]}>{(p) => <Input {...p} name="lender" maxLength={80} />}</Field>
      <Field name="note" label="Note" error={e.note?.[0]}>{(p) => <Input {...p} name="note" maxLength={200} />}</Field>
    </>}
  </EntryDialog>;
}

function AttestDialog({ kind }: { kind: "HARD_ENQUIRY" | "LATE_PAYMENT" }) {
  const noun = kind === "HARD_ENQUIRY" ? "enquiries" : "late payments";
  return <EntryDialog
    trigger={<Button variant="link" size="sm">My {noun} list is complete</Button>}
    title={`Your ${noun} list is complete`}
    description={`You confirm that every ${noun === "enquiries" ? "enquiry" : "late payment"} in the last 12 months is recorded here. Without this, "none recorded" stays unknown. It lapses after 183 days.`}
    action={attestCreditListAction}>
    {(e) => <>
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="windowMonths" value="12" />
      <Field name="attestedOn" label="Checked on" required error={e.attestedOn?.[0]}>{(p) => <DatePicker {...p} name="attestedOn" required />}</Field>
    </>}
  </EntryDialog>;
}

function RemoveRecord({ table, id, label }: { table: string; id: string; label: string }) {
  const [armed, setArmed] = React.useState(false);
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(removeCreditRecordAction, null);
  const actionKept = useKeptForm(action, state);
  return <li>
    <span>{label}</span>
    {armed
      ? <form {...actionKept} className={styles.actions}>
        <input type="hidden" name="table" value={table} /><input type="hidden" name="id" value={id} />
        <Button type="submit" variant="destructive" size="xs" loading={pending} disabled={pending}>Confirm remove</Button>
        <Button type="button" variant="ghost" size="xs" onClick={() => setArmed(false)}>Keep</Button>
        {state && !state.ok && <Status state={state} />}
      </form>
      : <Button type="button" variant="ghost" size="xs" onClick={() => setArmed(true)} aria-label={`Remove ${label}`}>Remove</Button>}
  </li>;
}

function subscribeHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

export function CreditHealthSubRow({ model, error = null }: { model: CreditPanelModel; error?: string | null }) {
  // Deep link from /cards (`/standing#credit-health`) opens the panel; a click then takes over.
  const linked = React.useSyncExternalStore(subscribeHash, () => window.location.hash === "#credit-health", () => false);
  const [toggled, setOpen] = React.useState<boolean | null>(null);
  const open = toggled ?? linked;
  const panelId = "credit-health-panel";
  return <div id="credit-health" className={open ? styles.open : undefined}>
    <button type="button" className={styles.subrow} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
      <ChevronRight className={styles.chevron} size={14} aria-hidden="true" />
      <span className={styles.subLabel}>Credit health · supplementary</span>
      <span className={styles.subValue}>{error ? "—" : model.value}</span>
    </button>
    {open && <section id={panelId} className={styles.panel} aria-label="Credit health">
      <p className={styles.eyebrow}>Credit health · part of Debt</p>
      {error
        ? <p className={styles.error} role="alert">{error} Reload the page to try again.</p>
        : <PanelBody model={model} />}
    </section>}
  </div>;
}

function PanelBody({ model }: { model: CreditPanelModel }) {
  if (model.state === "empty") {
    return <>
      <p className={styles.line}>No credit data yet. Add your latest bureau score to start.</p>
      <div className={styles.actions}><ScoreDialog raised /></div>
    </>;
  }
  return <>
    {model.score
      ? <div className={styles.scoreBlock}>
        <p className={styles.scoreFigure}>{model.score.figure}</p>
        <div className={styles.scoreMeta}>
          <span>{model.score.bureau} · {model.score.band}</span>
          <span>As of {model.score.asOf} · {model.score.source}</span>
        </div>
      </div>
      : <p className={styles.line}>No bureau score recorded.</p>}
    {model.provisional && <p className={styles.line}>Provisional — {model.provisional}</p>}
    {model.state === "unknown" && model.reason && <p className={styles.line}>Unknown: {model.reason}. Debt is scored without it.</p>}
    <p className={styles.line}>{model.debtLine}</p>
    <ul className={styles.signals}>
      {model.signals.map((s) => <li key={s.key} className={styles.signal}>
        <span className={styles.signalName}>{s.label}<InfoButton label={`How ${s.label.toLowerCase()} is worked out`} explanation={s.formula} /></span>
        <span className={styles.tag}>{STATUS_TAG[s.status]}</span>
        <span className={styles.signalValue}>{s.value}</span>
        <p className={styles.signalDetail}>{s.detail}</p>
      </li>)}
    </ul>
    <div className={styles.actions}>
      <ScoreDialog raised />
      <EventDialog kind="HARD_ENQUIRY" />
      <AttestDialog kind="HARD_ENQUIRY" />
      <EventDialog kind="LATE_PAYMENT" />
      <AttestDialog kind="LATE_PAYMENT" />
    </div>
    {model.records.length > 0 && <ul className={styles.records} aria-label="Recorded credit facts">
      {model.records.map((r) => <RemoveRecord key={`${r.table}:${r.id}`} {...r} />)}
    </ul>}
  </>;
}

/** Loading state: matches the sub-row's footprint. */
export function CreditHealthSubRowSkeleton() {
  return <div className={styles.subrow} aria-busy="true"><span className={styles.subLabel}>Credit health · supplementary</span><span className={styles.subValue}>…</span></div>;
}
