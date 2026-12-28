"use client";

import * as React from "react";
import { Button } from "../../../../components/ui/button";
import { Spinner } from "../../../../components/ui/spinner";
import {
  Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "../../../../components/ui/dialog";
import type { HorizonChoice } from "@/domain/horizon";
import { confirmReallocation, previewReallocation } from "../reallocation-actions";
import type { WorthLineKind } from "../_model/liquidity-bucket-builder";
import { HorizonSelectionPolicy } from "../_model/horizon-selection-policy";
import type { ReallocationImpactView } from "../_model/reallocation-impact-presenter";
import styles from "./worth.module.css";

type Status = { tone: "error" | "stale"; text: string } | null;
const policy = new HorizonSelectionPolicy();
const HORIZONS = ["SHORT", "MID", "LONG"] as const;

/** The reallocation dialog: choose a horizon, see the server's impact preview, confirm with compare-and-set. */
export function ReallocationDialog({ kind, id, name, onClose }: {
  kind: WorthLineKind; id: string; name: string; onClose: (changed: boolean) => void;
}) {
  const [base, setBase] = React.useState<ReallocationImpactView | null>(null);
  const [impact, setImpact] = React.useState<{ choice: HorizonChoice; view: ReallocationImpactView } | null>(null);
  const [choice, setChoice] = React.useState<HorizonChoice | null>(null);
  const [status, setStatus] = React.useState<Status>(null);
  const [loading, startLoading] = React.useTransition();
  const [saving, startSaving] = React.useTransition();
  const idempotencyKey = React.useRef<string | null>(null);
  const groupId = React.useId();

  const load = React.useCallback((to: HorizonChoice | null) => {
    startLoading(async () => {
      const result = await previewReallocation(kind, id, to ?? "DEFAULT");
      if (!result.ok) { setStatus({ tone: "error", text: "This line could not be loaded. Close and try again." }); return; }
      if (to === null) {
        // First load: the baseline (current horizon, version, default). The modal starts on the current horizon.
        setBase(result.impact);
        setChoice(policy.initial(result.impact.from));
        setImpact(null);
        return;
      }
      setImpact({ choice: to, view: result.impact });
    });
  }, [kind, id]);

  React.useEffect(() => { load(null); }, [load]);

  const pick = (next: HorizonChoice) => { setChoice(next); setStatus((s) => (s?.tone === "stale" ? s : null)); load(next); };

  const confirm = () => {
    if (!base || !choice) return;
    idempotencyKey.current ??= crypto.randomUUID();
    const form = new FormData();
    form.set("kind", kind);
    form.set("id", id);
    form.set("horizon", choice);
    form.set("expectedHorizon", base.expected.horizon ?? "");
    form.set("expectedVersion", base.expected.version);
    form.set("idempotencyKey", idempotencyKey.current);
    startSaving(async () => {
      const result = await confirmReallocation(form);
      if (result.ok) { onClose(result.outcome !== "UNCHANGED"); return; }
      if (result.code === "STALE" && "impact" in result) {
        idempotencyKey.current = null;
        setStatus({ tone: "stale", text: "This line changed since you opened it. Review the new figures and confirm again." });
        if (result.impact) { setBase(result.impact); setImpact(null); load(choice); } else load(null);
        return;
      }
      setStatus({ tone: "error", text: "That reallocation could not be saved. Close and try again." });
    });
  };

  const wanted = base !== null && choice !== null && policy.changes(choice, base);
  const shown = wanted && impact?.choice === choice ? impact.view : null;
  const canConfirm = !saving && !loading && shown !== null;
  return <Dialog open onOpenChange={(next) => { if (!next && !saving) onClose(false); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Reallocate {base?.lineName ?? name}</DialogTitle>
        <DialogDescription>{base ? <>Worth {base.lineValue} · now in {base.from ? HorizonSelectionPolicy.MEANINGS[base.from].label : "no horizon"}{base.source === "OWNER" ? " (your choice)" : ""}</> : "Loading this line…"}</DialogDescription>
      </DialogHeader>
      <DialogBody>
      {base === null && !status ? <p className={styles.muted}><Spinner /> Loading…</p> : null}
      {base && (
        <fieldset className={styles.choices} aria-labelledby={`${groupId}-legend`} disabled={saving}>
          <legend id={`${groupId}-legend`} className={styles.eyebrow}>Move it to</legend>
          <div className={styles.choiceGrid}>
            {HORIZONS.map((h) => {
              const meaning = HorizonSelectionPolicy.MEANINGS[h];
              const now = base.from === h;
              return <label key={h} className={styles.choiceTile} data-selected={choice === h} data-current={now}>
                <input type="radio" className={styles.choiceInput} name={`${groupId}-horizon`} value={h} checked={choice === h} onChange={() => pick(h)} />
                <span className={styles.choiceTop}>
                  <span className={styles.choiceName}>{meaning.label}</span>
                  {now ? <span className={styles.choiceTag}>Now</span> : base.defaultHorizon === h ? <span className={styles.choiceTagMuted}>Default</span> : null}
                </span>
                <span className={styles.choiceMeaning}>{meaning.meaning}</span>
              </label>;
            })}
          </div>
          {base.source === "OWNER" && (
            <button type="button" className={styles.choiceReset} data-selected={choice === "DEFAULT"} onClick={() => pick("DEFAULT")}>
              {choice === "DEFAULT" ? "✓ " : ""}Reset to the default{base.defaultHorizon ? ` (${HorizonSelectionPolicy.MEANINGS[base.defaultHorizon].label})` : ""}
            </button>
          )}
        </fieldset>
      )}
      {base && (
        <div aria-live="polite" aria-busy={loading} className={styles.impactPanel}>
          <span className={styles.eyebrow}>What changes</span>
          {wanted ? (
            <dl className={styles.impact}>
              <ImpactRow label="Net worth" pair={shown?.net ?? null} />
              <ImpactRow label="Total worth" pair={shown?.total ?? null} />
            </dl>
          ) : <p className={styles.muted}>Nothing yet. Choose where this money belongs and the effect on your worth shows here before you confirm.</p>}
        </div>
      )}
      {status && <p role={status.tone === "error" ? "alert" : "status"} className={status.tone === "error" ? styles.error : styles.stale}>{status.text}</p>}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => onClose(false)} disabled={saving}>CANCEL</Button>
        <Button type="button" onClick={confirm} disabled={!canConfirm}>{saving ? <><Spinner /> Reallocating</> : "Reallocate"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function ImpactRow({ label, pair }: { label: string; pair: ReallocationImpactView["net"] | null }) {
  return <div className={styles.impactRow}>
    <dt>{label}</dt>
    <dd>
      {pair === null ? "…" : pair.change === null ? <><span className={styles.impactAfter}>{pair.after}</span><span className={styles.muted}>unchanged</span></> : (
        <><span className={styles.impactBefore}>{pair.before}</span>
          <span className={styles.impactAfter}>{pair.after}</span>
          <span className={pair.direction === "up" ? styles.gain : styles.loss}>{pair.direction === "up" ? "▲" : "▼"} {pair.change}</span></>
      )}
    </dd>
  </div>;
}
