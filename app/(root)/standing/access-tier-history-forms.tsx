"use client";

/**
 * Access tier history — the write surfaces (step 6): lifecycle event form, row
 * edit/remove/restore, and the backfill review. Every call goes through the server
 * actions; inline field errors come from the action's `fieldErrors`.
 */
import { useState, useTransition } from "react";
import type { CardOptionView, LifecycleEventView, ProposalView } from "@/app/access-tier-history.usecases";
import { acceptBackfill, editCardEvent, recordCardEvent, removeCardEvent, restoreCardEvent, undoBackfill, type HistoryActionResult } from "./access-tier-history-actions";
import { FormModal } from "../../../components/ui/form-modal";
import { useReportToModal } from "@/ui/form-modal-context";
import styles from "./access-tier-history.module.css";

export type ProductChoice = { id: string; label: string; issuer: string };
type Kind = LifecycleEventView["kind"];
type Precision = LifecycleEventView["precision"];
type Failure = Extract<HistoryActionResult, { ok: false }>;

const FORM_KINDS: { value: Kind; label: string }[] = [
  { value: "OPENED", label: "Opened" },
  { value: "PRODUCT_CHANGED", label: "Product changed" },
  { value: "CLOSED", label: "Closed" },
  { value: "MARKED_INACTIVE", label: "Marked inactive" },
  { value: "ADDON_SET", label: "Add-on status" },
];
const needsProduct = (k: Kind) => k === "OPENED" || k === "PRODUCT_CHANGED";

function FieldError({ id, errors }: { id: string; errors?: string[] }) {
  if (!errors?.length) return null;
  return <p id={id} className={styles.fieldError} role="alert">{errors.join(" ")}</p>;
}

function ProductSelect({ id, name, value, onChange, choices, invalid, describedBy, ariaLabel }: { id: string; name: string; value: string; onChange: (v: string) => void; choices: readonly ProductChoice[]; invalid?: boolean; describedBy?: string; ariaLabel?: string }) {
  const issuers = [...new Set(choices.map((c) => c.issuer))];
  return <select id={id} name={name} className={styles.input} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={invalid || undefined} aria-describedby={describedBy} aria-label={ariaLabel}>
    <option value="">Choose a product…</option>
    {issuers.map((issuer) => <optgroup key={issuer} label={issuer}>
      {choices.filter((c) => c.issuer === issuer).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
    </optgroup>)}
  </select>;
}

/* ═══ Event form (create or edit) ═══ */

export function LifecycleEventForm({ cards, choices, today, event, onDone }: { cards: readonly CardOptionView[]; choices: readonly ProductChoice[]; today: string; event?: LifecycleEventView; onDone?: () => void }) {
  const editing = event !== undefined;
  const [accountId, setAccountId] = useState(event?.accountId ?? cards[0]?.accountId ?? "");
  const [kind, setKind] = useState<Kind>(event?.kind ?? "OPENED");
  const [effectiveOn, setEffectiveOn] = useState(event?.effectiveOn ?? today);
  const [precision, setPrecision] = useState<Precision>(event?.precision === "MONTH" ? "MONTH" : "EXACT");
  const [productId, setProductId] = useState(event?.productId ?? cards.find((c) => c.accountId === accountId)?.currentProductId ?? "");
  const [isAddOn, setIsAddOn] = useState(event?.isAddOn ?? false);
  const [note, setNote] = useState(event?.note ?? "");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const fe = failure?.fieldErrors ?? {};
  const prefix = editing ? `ath-edit-${event.id}` : "ath-new";

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setFailure(null); setSaved(null);
    if (effectiveOn > today) { setFailure({ ok: false, code: "VALIDATION_FAILED", message: "Fix the highlighted fields.", fieldErrors: { effectiveOn: ["The date can't be in the future."] } }); return; }
    start(async () => {
      const result = editing
        ? await editCardEvent(event.id, { effectiveOn, precision, note: note.trim() || null, ...(needsProduct(kind) ? { productId: productId || null } : {}), ...(kind === "ADDON_SET" ? { isAddOn } : {}) })
        : await recordCardEvent({ accountId, kind, effectiveOn, precision, note: note.trim() || null, ...(needsProduct(kind) ? { productId: productId || null } : {}), ...(kind === "ADDON_SET" ? { isAddOn } : {}) });
      if (!result.ok) { setFailure(result); return; }
      setSaved(editing ? "Event updated." : "Event recorded.");
      if (!editing) setNote("");
      onDone?.();
    });
  }

  if (cards.length === 0) return <p className={styles.line}>Add a credit card account first; events belong to a card.</p>;
  return <form className={styles.form} onSubmit={submit} noValidate aria-label={editing ? "Edit card event" : "Record a card event"}>
    <div className={styles.formGrid}>
      <label className={styles.field} htmlFor={`${prefix}-card`}><span className={styles.label}>Card</span>
        <select id={`${prefix}-card`} className={styles.input} value={accountId} disabled={editing} onChange={(e) => { setAccountId(e.target.value); setProductId(cards.find((c) => c.accountId === e.target.value)?.currentProductId ?? ""); }} aria-invalid={fe.accountId ? true : undefined} aria-describedby={fe.accountId ? `${prefix}-card-err` : undefined}>
          {cards.map((c) => <option key={c.accountId} value={c.accountId}>{c.name}{c.isClosed ? " (closed)" : ""}</option>)}
        </select>
        <FieldError id={`${prefix}-card-err`} errors={fe.accountId} />
      </label>
      <label className={styles.field} htmlFor={`${prefix}-kind`}><span className={styles.label}>What happened</span>
        <select id={`${prefix}-kind`} className={styles.input} value={kind} disabled={editing} onChange={(e) => setKind(e.target.value as Kind)} aria-invalid={fe.kind ? true : undefined} aria-describedby={fe.kind ? `${prefix}-kind-err` : undefined}>
          {(editing && !FORM_KINDS.some((k) => k.value === kind) ? [...FORM_KINDS, { value: kind, label: kind }] : FORM_KINDS).map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
        <FieldError id={`${prefix}-kind-err`} errors={fe.kind} />
      </label>
      <label className={styles.field} htmlFor={`${prefix}-date`}><span className={styles.label}>Date</span>
        <input id={`${prefix}-date`} type="date" className={styles.input} value={effectiveOn} max={today} required onChange={(e) => setEffectiveOn(e.target.value)} aria-invalid={fe.effectiveOn ? true : undefined} aria-describedby={fe.effectiveOn ? `${prefix}-date-err` : undefined} />
        <FieldError id={`${prefix}-date-err`} errors={fe.effectiveOn} />
      </label>
      <label className={styles.field} htmlFor={`${prefix}-precision`}><span className={styles.label}>How sure</span>
        <select id={`${prefix}-precision`} className={styles.input} value={precision} onChange={(e) => setPrecision(e.target.value as Precision)} aria-invalid={fe.precision ? true : undefined} aria-describedby={fe.precision ? `${prefix}-precision-err` : undefined}>
          <option value="EXACT">Exact day</option>
          <option value="MONTH">Month only</option>
        </select>
        <FieldError id={`${prefix}-precision-err`} errors={fe.precision} />
      </label>
      {needsProduct(kind) && <label className={styles.field} htmlFor={`${prefix}-product`}><span className={styles.label}>Product</span>
        <ProductSelect id={`${prefix}-product`} name="productId" value={productId} onChange={setProductId} choices={choices} invalid={!!fe.productId} describedBy={fe.productId ? `${prefix}-product-err` : undefined} />
        <FieldError id={`${prefix}-product-err`} errors={fe.productId} />
      </label>}
      {kind === "ADDON_SET" && <label className={styles.check} htmlFor={`${prefix}-addon`}>
        <input id={`${prefix}-addon`} type="checkbox" checked={isAddOn} onChange={(e) => setIsAddOn(e.target.checked)} aria-describedby={fe.isAddOn ? `${prefix}-addon-err` : undefined} />
        <span>This is an add-on card</span>
        <FieldError id={`${prefix}-addon-err`} errors={fe.isAddOn} />
      </label>}
      <label className={styles.field} htmlFor={`${prefix}-note`}><span className={styles.label}>Note (optional)</span>
        <input id={`${prefix}-note`} className={styles.input} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} aria-invalid={fe.note ? true : undefined} aria-describedby={fe.note ? `${prefix}-note-err` : undefined} />
        <FieldError id={`${prefix}-note-err`} errors={fe.note} />
      </label>
    </div>
    <div className={styles.actions}>
      <button type="submit" className={styles.primary} disabled={pending}>{pending ? "Saving…" : editing ? "Save changes" : "Record event"}</button>
      {onDone && editing && <button type="button" className={styles.textButton} onClick={onDone}>Cancel</button>}
    </div>
    <p className={styles.status} role="status" aria-live="polite">{failure ? failure.message : saved ?? ""}</p>
  </form>;
}

/* ═══ Event row actions ═══ */

export function LifecycleEventActions({ event, cards, choices, today }: { event: LifecycleEventView; cards: readonly CardOptionView[]; choices: readonly ProductChoice[]; today: string }) {
  const [mode, setMode] = useState<"idle" | "edit" | "confirm" | "removed">("idle");
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const remove = () => start(async () => {
    const r = await removeCardEvent(event.id);
    if (r.ok) { setMode("removed"); setMessage("Event removed."); } else { setMode("idle"); setMessage(r.message); }
  });
  const restore = () => start(async () => {
    const r = await restoreCardEvent(event.id);
    if (r.ok) { setMode("idle"); setMessage("Event restored."); } else setMessage(r.message);
  });
  return <div className={styles.rowActions}>
    {mode === "idle" && <>
      <button type="button" className={styles.textButton} onClick={() => { setMessage(""); setMode("edit"); }} aria-label={`Edit ${event.kind.toLowerCase()} event for ${event.accountName} on ${event.effectiveOn}`}>Edit</button>
      <button type="button" className={styles.textButton} onClick={() => { setMessage(""); setMode("confirm"); }} aria-label={`Remove event for ${event.accountName} on ${event.effectiveOn}`}>Remove</button>
    </>}
    {mode === "confirm" && <span className={styles.confirm} role="group" aria-label="Confirm removal">
      <span>Remove this event?</span>
      <button type="button" className={styles.danger} onClick={remove} disabled={pending}>{pending ? "Removing…" : "Yes, remove"}</button>
      <button type="button" className={styles.textButton} onClick={() => setMode("idle")} disabled={pending}>Keep</button>
    </span>}
    {mode === "removed" && <button type="button" className={styles.textButton} onClick={restore} disabled={pending}>{pending ? "Restoring…" : "Restore"}</button>}
    {mode === "edit" && <LifecycleEventForm cards={cards} choices={choices} today={today} event={event} onDone={() => setMode("idle")} />}
    <span className={styles.status} role="status" aria-live="polite">{message}</span>
  </div>;
}

/* ═══ Backfill review ═══ */

type Draft = { include: boolean; effectiveOn: string; edited: boolean; precision: Precision; productId: string };

/** Keeps the modal around it from being dismissed while a save runs. */
function HoldModal({ pending }: { pending: boolean }) {
  useReportToModal(null, { pending });
  return null;
}

/** The table opens in a modal; the outcome and its Undo stay on the page, so closing never loses them. */
export function BackfillReview({ proposals, choices, today }: { proposals: readonly ProposalView[]; choices: readonly ProductChoice[]; today: string }) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [failure, setFailure] = useState<Failure | null>(null);
  // Newest last: a second accept must not cost the first one its Undo.
  const [batches, setBatches] = useState<readonly { id: string; count: number }[]>([]);
  const batch = batches.at(-1) ?? null;
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  // Only edits are stored: suggestions can arrive after this has mounted.
  const draftOf = (p: ProposalView, all = drafts): Draft => all[p.key] ?? { include: true, effectiveOn: p.effectiveOn, edited: false, precision: p.precision, productId: p.productId ?? "" };
  const set = (p: ProposalView, patch: Partial<Draft>) => setDrafts((all) => ({ ...all, [p.key]: { ...draftOf(p, all), ...patch } }));
  const chosen = proposals.filter((p) => draftOf(p).include);
  const missing = chosen.filter((p) => p.needsProduct && p.kind === "OPENED" && !draftOf(p).productId);
  const future = chosen.filter((p) => draftOf(p).effectiveOn > today);

  function accept() {
    setFailure(null); setMessage("");
    start(async () => {
      const rows = chosen.map((p) => {
        const d = draftOf(p);
        // P8c-2: the proposal's own precision unless the owner edited the date.
        return { accountId: p.accountId, kind: p.kind, effectiveOn: d.effectiveOn, precision: d.edited ? d.precision : p.precision, productId: d.productId || null, source: p.source === "WALLET_IMPORT" ? "WALLET_IMPORT" as const : "BACKFILL" as const };
      });
      const r = await acceptBackfill(rows);
      if (!r.ok) { setFailure(r); return; }
      const { batchId: id, count } = r;
      setBatches((all) => [...all, { id, count }]);
      setConfirmUndo(false);
      setMessage(`${r.count} event${r.count === 1 ? "" : "s"} accepted.`);
    });
  }
  function undo() {
    if (!batch) return;
    start(async () => {
      const r = await undoBackfill(batch.id);
      setConfirmUndo(false);
      if (r.ok) { setBatches((all) => all.filter((one) => one.id !== batch.id)); setMessage(`Undone — ${r.tombstoned} event${r.tombstoned === 1 ? "" : "s"} removed.`); } else setMessage(r.message);
    });
  }

  const accepted = batch && <div className={styles.sub}>
    <p className={styles.line} role="status" aria-live="polite">{message}</p>
    {confirmUndo
      ? <span className={styles.confirm} role="group" aria-label="Confirm undo"><span>Undo the {batches.length > 1 ? "last " : ""}{batch.count} accepted event{batch.count === 1 ? "" : "s"}?</span>
        <button type="button" className={styles.danger} onClick={undo} disabled={pending}>{pending ? "Undoing…" : "Yes, undo"}</button>
        <button type="button" className={styles.textButton} onClick={() => setConfirmUndo(false)} disabled={pending}>Keep them</button></span>
      : <button type="button" className={styles.textButton} onClick={() => setConfirmUndo(true)}>Undo</button>}
  </div>;
  if (proposals.length === 0) return accepted ? accepted : message ? <p className={styles.line} role="status">{message}</p> : null;
  return <section className={styles.sub} aria-labelledby="ath-review">
    <h3 id="ath-review" className={styles.subTitle}>Suggested dates ({proposals.length})</h3>
    <p className={styles.meta}>Worked out from your entries. Accept them in one go; you can undo.</p>
    {accepted}
    <FormModal key={batch?.id ?? "none"} label="Review dates" title="Review suggested dates" closeOnSave={false}>
    <HoldModal pending={pending} />
    <ul className={styles.events}>{proposals.map((p) => {
      const d = draftOf(p);
      const chooseProduct = p.kind === "OPENED" && (p.needsProduct || !p.productId);
      return <li key={p.key} className={styles.event}>
        <label className={styles.check}>
          <input type="checkbox" checked={d.include} onChange={(e) => set(p, { include: e.target.checked })} aria-label={`Use ${p.kind.toLowerCase()} for ${p.accountName}`} />
          <span>{p.accountName} · {p.kind === "OPENED" ? "Opened" : "Closed"}</span>
        </label>
        <p className={styles.meta}>{p.reason}</p>
        <div className={styles.formGrid}>
          <div className={styles.field}><span className={styles.label}>Date</span>
            <input type="date" className={styles.input} value={d.effectiveOn} max={today} aria-label={`Date for ${p.accountName}`} aria-invalid={d.effectiveOn > today || undefined}
              onChange={(e) => set(p, { effectiveOn: e.target.value, edited: e.target.value !== p.effectiveOn, precision: e.target.value !== p.effectiveOn ? (d.edited ? d.precision : "EXACT") : p.precision })} /></div>
          <div className={styles.field}><span className={styles.label}>How sure</span>
            {d.edited
              ? <select className={styles.input} value={d.precision} onChange={(e) => set(p, { precision: e.target.value as Precision })} aria-label={`How sure is the date for ${p.accountName}`}>
                <option value="EXACT">Exact day</option><option value="MONTH">Month only</option></select>
              : <span className={styles.line}>{p.precision.toLowerCase()}</span>}</div>
          {chooseProduct && <div className={styles.field}><span className={styles.label}>Product</span>
            <ProductSelect id={`ath-bf-${p.key}`} name="productId" value={d.productId} onChange={(v) => set(p, { productId: v })} choices={choices} invalid={d.include && !d.productId} ariaLabel={`Product for ${p.accountName}`} />
            {d.include && p.needsProduct && !d.productId && <p className={styles.fieldError}>Choose a product to accept this row.</p>}</div>}
        </div>
      </li>;
    })}</ul>
    {failure && <p className={styles.fieldError} role="alert">{failure.message}{failure.fieldErrors ? ` ${Object.values(failure.fieldErrors).flat().join(" ")}` : ""}</p>}
    <div className={styles.actions}>
      <button type="button" className={styles.primary} onClick={accept} disabled={pending || chosen.length === 0 || missing.length > 0 || future.length > 0}>{pending ? "Accepting…" : `Accept ${chosen.length} event${chosen.length === 1 ? "" : "s"}`}</button>
      {missing.length > 0 && <span className={styles.meta}>{missing.length} row{missing.length === 1 ? "" : "s"} still need a product.</span>}
    </div>
    </FormModal>
    {!batch && <p className={styles.status} role="status" aria-live="polite">{message}</p>}
  </section>;
}
