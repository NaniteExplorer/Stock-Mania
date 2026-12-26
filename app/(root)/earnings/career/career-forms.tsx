"use client";

import * as React from "react";
import { DatePicker } from "@/ui/date-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { EmployerLogo } from "@/ui/employers/employer-logo";
import { EMPLOYER_PRESETS, LOCATION_PRESETS, presetKeywords, ROLE_PRESETS, TEAM_PRESETS } from "@/ui/employers/presets";
import type { ActionState } from "@/ui/action-state";
import { changeCareerRecordAction, saveEmploymentAction, saveRevisionAction } from "./actions";
import { liveFormFigures } from "./career-live";
import styles from "./career.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
/** Plain serialisable initial values, so server components can hand them over. */
export type EmploymentInitial = Partial<Record<"id" | "employerName" | "role" | "team" | "location" | "startedOn" | "endedOn" | "endReason" | "notes", string>>;
export type RevisionInitial = Record<string, string>;

const COMPONENT_FIELDS: readonly { name: string; label: string; hint?: string }[] = [
  { name: "c_BASE", label: "Base / fixed" },
  { name: "c_HRA_ALLOWANCES", label: "HRA & allowances" },
  { name: "c_VARIABLE_TARGET", label: "Variable (target)", hint: "The target, not the payout." },
  { name: "c_JOINING_BONUS", label: "Joining bonus", hint: "One-time: counts in full in its year." },
  { name: "c_RETENTION_BONUS", label: "Retention bonus", hint: "One-time." },
  { name: "c_EMPLOYER_PF", label: "Employer PF" },
  { name: "c_GRATUITY", label: "Gratuity" },
  { name: "c_BENEFITS", label: "Benefits" },
  { name: "c_OTHER", label: "Other" },
];

function Status({ state }: { state: ActionState | null }) {
  return <p role="status" aria-live="polite" className={state ? (state.ok ? styles.ok : styles.error) : undefined}>{state?.message}</p>;
}

type SaveState = ActionState & { createdId?: string };

function useSaved(state: SaveState | null, onSaved?: (createdId?: string) => void) {
  const last = React.useRef<SaveState | null>(null);
  React.useEffect(() => {
    if (state && state !== last.current && state.ok) onSaved?.(state.createdId);
    last.current = state;
  }, [state, onSaved]);
}

const EMPLOYER_OPTIONS: readonly ComboboxOption[] = EMPLOYER_PRESETS.map((p) => ({ value: p.name, label: p.name, keywords: presetKeywords(p), leading: <EmployerLogo name={p.name} domain={p.domain} size={20} /> }));
const ROLE_OPTIONS: readonly ComboboxOption[] = ROLE_PRESETS.map((r) => ({ value: r, label: r }));
const LOCATION_OPTIONS: readonly ComboboxOption[] = LOCATION_PRESETS.map((r) => ({ value: r, label: r }));
const END_REASON_OPTIONS = [{ value: "SWITCH", label: "Switched jobs" }, { value: "LAYOFF", label: "Laid off" }, { value: "OTHER", label: "Other" }] as const;
const KIND_OPTIONS = [{ value: "JOINING", label: "Joining" }, { value: "APPRAISAL", label: "Appraisal" }, { value: "PROMOTION", label: "Promotion" }, { value: "COUNTER_OFFER", label: "Counter-offer" }, { value: "CORRECTION", label: "Correction" }] as const;

function Footer({ pending, submit, state }: { pending: boolean; submit: string; state: ActionState | null }) {
  return <DialogFooter className={styles.footer}>
    <Status state={state} />
    <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
    <Button type="submit" loading={pending} disabled={pending}>{submit}</Button>
  </DialogFooter>;
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return <fieldset className={styles.section}><legend className={styles.sectionLabel}>{label}</legend>{children}</fieldset>;
}

export function EmploymentForm({ initial = {}, onSaved }: { initial?: EmploymentInitial; onSaved?: (createdId?: string) => void }) {
  const [state, action, pending] = React.useActionState<SaveState | null, FormData>(saveEmploymentAction, null);
  const actionKept = useKeptForm(action, state);
  useSaved(state, onSaved);
  const [current, setCurrent] = React.useState(!initial.endedOn);
  const [reason, setReason] = React.useState(initial.endReason ?? "");
  const [employer, setEmployer] = React.useState(initial.employerName ?? "");
  const e = state?.fieldErrors ?? {};
  const teamList = React.useId();
  return <form {...actionKept}>
    <div className={styles.body}>
      {initial.id && <input type="hidden" name="id" value={initial.id} />}
      <Group label="Company">
        <Field name="employerName" label="Employer" required hint="Pick from the list or type any name." error={e.employerName?.[0]}>{(p) => <div className={styles.withLogo}>
          <EmployerLogo name={employer || "?"} size={32} />
          <Combobox {...p} name="employerName" options={EMPLOYER_OPTIONS} defaultValue={initial.employerName} onValueChange={setEmployer} required placeholder="Search companies" />
        </div>}</Field>
      </Group>
      <Group label="Role">
        <Field name="role" label="Role" required error={e.role?.[0]}>{(p) => <Combobox {...p} name="role" options={ROLE_OPTIONS} defaultValue={initial.role} required placeholder="e.g. SDE II" />}</Field>
        <Field name="team" label="Team" error={e.team?.[0]}>{(p) => <><Input {...p} name="team" defaultValue={initial.team} list={teamList} placeholder="e.g. Payments" /><datalist id={teamList}>{TEAM_PRESETS.map((t) => <option key={t} value={t} />)}</datalist></>}</Field>
        <Field name="location" label="Location" error={e.location?.[0]}>{(p) => <Combobox {...p} name="location" options={LOCATION_OPTIONS} defaultValue={initial.location} placeholder="City or Remote" />}</Field>
      </Group>
      <Group label="Dates">
        <Field name="startedOn" label="Started" required error={e.startedOn?.[0]}>{(p) => <DatePicker {...p} name="startedOn" defaultValue={initial.startedOn} required />}</Field>
        <div className={styles.fullRow}><Switch name="current" checked={current} onChange={(ev) => setCurrent(ev.target.checked)} label="I currently work here" /></div>
        {!current && <>
          <Field name="endedOn" label="Left" required error={e.endedOn?.[0]}>{(p) => <DatePicker {...p} name="endedOn" defaultValue={initial.endedOn} required />}</Field>
          <Field name="endReason" label="Why you left" required error={e.endReason?.[0]}>{() => <>
            <input type="hidden" name="endReason" value={reason} />
            <SegmentedControl aria-label="Why you left" options={END_REASON_OPTIONS} value={reason} onValueChange={setReason} />
          </>}</Field>
        </>}
      </Group>
    </div>
    <Footer pending={pending} state={state} submit={initial.id ? "Save job" : "Add job"} />
  </form>;
}

export function RevisionForm({ employments, initial = {}, onSaved }: { employments: readonly { id: string; label: string }[]; initial?: RevisionInitial; onSaved?: () => void }) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(saveRevisionAction, null);
  const actionKept = useKeptForm(action, state);
  useSaved(state, onSaved);
  const hasBreakdown = COMPONENT_FIELDS.some((f) => initial[f.name]) || Boolean(initial.grantValue);
  const hasInHand = ["gross", "net"].some((k) => initial[k]);
  const [breakdown, setBreakdown] = React.useState(hasBreakdown);
  const [inHand, setInHand] = React.useState(hasInHand);
  const [kind, setKind] = React.useState(initial.kind ?? "APPRAISAL");
  const [values, setValues] = React.useState<Record<string, string>>(initial);
  const live = liveFormFigures(values);
  const e = state?.fieldErrors ?? {};
  const bind = (name: string) => ({ name, defaultValue: initial[name], onChange: (ev: React.ChangeEvent<HTMLInputElement>) => setValues((v) => ({ ...v, [name]: ev.target.value })) });
  const lockedJob = Boolean(initial.id || initial.employmentId);
  return <form {...actionKept}>
    <div className={styles.body}>
      {initial.id && <input type="hidden" name="id" value={initial.id} />}
      <input type="hidden" name="kind" value={kind} />
      <Group label="What changed">
        {lockedJob
          ? <input type="hidden" name="employmentId" value={initial.employmentId} />
          : <Field name="employmentId" label="Job" required error={e.employmentId?.[0]}>{(p) => <NativeSelect {...p} name="employmentId" defaultValue={employments[0]?.id} required>
              {employments.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </NativeSelect>}</Field>}
        <div className={styles.fullRow}><SegmentedControl aria-label="What changed" options={KIND_OPTIONS} value={kind} onValueChange={setKind} /></div>
        {e.kind?.[0] && <p className={styles.error}>{e.kind[0]}</p>}
        <Field name="effectiveOn" label="Effective from" required error={e.effectiveOn?.[0]}>{(p) => <DatePicker {...p} name="effectiveOn" defaultValue={initial.effectiveOn} required />}</Field>
        {kind === "PROMOTION" && <Field name="titleAtRevision" label="New title" required error={e.titleAtRevision?.[0]}>{(p) => <Combobox {...p} name="titleAtRevision" options={ROLE_OPTIONS} defaultValue={initial.titleAtRevision} required placeholder="e.g. Senior Software Engineer" />}</Field>}
      </Group>
      <Group label="Pay">
        <Field name="ctcTotal" label="Total CTC (annual, ₹)" hint="Including any ESOP/RSU. Blank = the breakdown's sum." error={e.ctcTotal?.[0]}>{(p) => <Input {...p} {...bind("ctcTotal")} inputMode="decimal" placeholder="e.g. 18,00,000" />}</Field>
        <div className={styles.fullRow}>
          <Button type="button" variant="link" size="xs" aria-expanded={breakdown} onClick={() => setBreakdown((b) => !b)}>{breakdown ? "Hide breakdown" : "+ Add breakdown"}</Button>
          <Button type="button" variant="link" size="xs" aria-expanded={inHand} onClick={() => setInHand((b) => !b)}>{inHand ? "Hide in-hand pay" : "+ Add monthly in-hand"}</Button>
        </div>
      </Group>
      <fieldset className={styles.section} hidden={!breakdown}>
        <legend className={styles.sectionLabel}>Annual breakdown</legend>
        {COMPONENT_FIELDS.map((f) => <Field key={f.name} name={f.name} label={f.label} hint={f.hint} error={e[f.name]?.[0]}>{(p) => <Input {...p} {...bind(f.name)} inputMode="decimal" />}</Field>)}
        <Field name="grantValue" label="ESOP / RSU grant value" hint="Notional; left out of cash CTC." error={e.grantValue?.[0]}>{(p) => <Input {...p} {...bind("grantValue")} inputMode="decimal" />}</Field>
        <Field name="units" label="Units" error={e.units?.[0]}>{(p) => <Input {...p} {...bind("units")} inputMode="numeric" />}</Field>
        <Field name="vestingYears" label="Vesting years" error={e.vestingYears?.[0]}>{(p) => <Input {...p} {...bind("vestingYears")} inputMode="numeric" />}</Field>
        <Field name="cliffMonths" label="Cliff (months)" error={e.cliffMonths?.[0]}>{(p) => <Input {...p} {...bind("cliffMonths")} inputMode="numeric" />}</Field>
        <Field name="vestingStartOn" label="Vesting starts" hint="Defaults to the effective date." error={e.vestingStartOn?.[0]}>{(p) => <DatePicker {...p} name="vestingStartOn" defaultValue={initial.vestingStartOn} />}</Field>
        <p className={styles.live} aria-live="polite">{live.unallocated ? <>Unallocated <span className={styles.figure}>{live.unallocated}</span> — kept as its own line, never spread over the components.</> : "Components match the total, or no total entered."}</p>
      </fieldset>
      <fieldset className={styles.section} hidden={!inHand}>
        <legend className={styles.sectionLabel}>Monthly in-hand pay</legend>
        {([["gross", "Gross monthly"], ["employeePf", "Employee PF"], ["professionalTax", "Professional tax"], ["tds", "TDS"], ["otherDeductions", "Other deductions"], ["net", "Net in-hand"]] as const).map(([name, label]) =>
          <Field key={name} name={name} label={label} hint={name === "net" ? "Blank = gross minus deductions." : undefined} error={e[name]?.[0]}>{(p) => <Input {...p} {...bind(name)} inputMode="decimal" />}</Field>)}
        <p className={styles.live} aria-live="polite">
          {live.derivedNet && <>Gross minus deductions: <span className={styles.figure}>{live.derivedNet}</span>. </>}
          {live.gap && <span className={styles.warn}>Your net differs by {live.gap}; both figures are kept.</span>}
        </p>
      </fieldset>
    </div>
    <Footer pending={pending} state={state} submit={initial.id ? "Save pay change" : "Add pay change"} />
  </form>;
}

/** Opens a form in a dialog; closes it once the save succeeds. A new job flows straight into "Add your joining CTC". */
export function FormDialog({ trigger, title, description, kind, employments = [], employmentInitial, revisionInitial, variant = "outline", size = "sm" }: {
  trigger: string; title: string; description: string; kind: "employment" | "revision";
  employments?: readonly { id: string; label: string }[]; employmentInitial?: EmploymentInitial; revisionInitial?: RevisionInitial; variant?: "default" | "outline" | "link"; size?: "sm" | "default";
}) {
  const [open, setOpen] = React.useState(false);
  const [joiningFor, setJoiningFor] = React.useState<string | null>(null);
  const close = React.useCallback(() => { setOpen(false); setJoiningFor(null); }, []);
  const afterJob = React.useCallback((createdId?: string) => { if (createdId) setJoiningFor(createdId); else setOpen(false); }, []);
  return <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setJoiningFor(null); }}>
    <DialogTrigger asChild><Button size={size} variant={variant}>{trigger}</Button></DialogTrigger>
    <DialogContent className={styles.sheet}>
      {joiningFor
        ? <><DialogHeader><DialogTitle>Add your joining CTC</DialogTitle><DialogDescription>Job saved. Now the pay you joined at — only the total is needed; add the breakdown now or later.</DialogDescription></DialogHeader>
            <RevisionForm key={joiningFor} employments={[]} initial={{ employmentId: joiningFor, kind: "JOINING" }} onSaved={close} /></>
        : <><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
            {kind === "employment" ? <EmploymentForm initial={employmentInitial} onSaved={afterJob} /> : <RevisionForm employments={employments} initial={revisionInitial} onSaved={close} />}</>}
    </DialogContent>
  </Dialog>;
}

/** Remove (tombstone). The row is kept in the database and the audit log. */
export function RemoveButton({ target, id, label }: { target: "employment" | "revision"; id: string; label: string }) {
  const [armed, setArmed] = React.useState(false);
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(changeCareerRecordAction, null);
  const actionKept = useKeptForm(action, state);
  if (!armed) return <Button type="button" variant="link" size="xs" onClick={() => setArmed(true)} aria-label={`Remove ${label}`}>Remove</Button>;
  return <form {...actionKept} className={styles.inline}>
    <input type="hidden" name="target" value={target} />
    <input type="hidden" name="id" value={id} />
    <span role="alert">{target === "employment" ? `Remove ${label} and all its pay changes?` : `Remove ${label}?`}</span>
    <Button type="submit" variant="destructive" size="xs" loading={pending} disabled={pending} aria-label={`Confirm remove ${label}`}>Confirm remove</Button>
    <Button type="button" variant="ghost" size="xs" onClick={() => setArmed(false)}>Keep</Button>
    {state && !state.ok && <span role="status" className={styles.error}>{state.message}</span>}
  </form>;
}
