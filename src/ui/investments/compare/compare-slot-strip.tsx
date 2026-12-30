import Link from "next/link";
import styles from "./compare.module.css";
import { CompareSlotLogo } from "./compare-slot-logo";

export interface CompareSlotView {
  readonly id: string;
  readonly symbol: string;
  readonly name: string;
  readonly descriptor: string;
  readonly color: string;
  /** Curated logo key, or null for the monogram tile. */
  readonly logoKey: string | null;
  readonly monogram: string;
  /** Link to the same comparison without this slot. */
  readonly removeHref: string;
}

export interface CompareCandidateView {
  readonly id: string;
  readonly symbol: string;
  readonly name: string;
  readonly descriptor: string;
  readonly selected: boolean;
}

/**
 * The slots row and the "+ Add" picker. The picker is a GET form inside a
 * native `<details>`, so it works before JavaScript loads and the result is a
 * shareable URL. More than four ticks are cut to four by the page.
 */
export function CompareSlotStrip({
  slots,
  candidates,
  maxSlots,
  rangeKey,
  viewKey,
}: {
  slots: readonly CompareSlotView[];
  candidates: readonly CompareCandidateView[];
  maxSlots: number;
  rangeKey: string;
  viewKey: string;
}) {
  const columns = Math.max(slots.length, 1);
  return (
    <section className={styles.slots} style={{ ["--cmp-slots" as string]: columns }} aria-label="Compared holdings">
      <div className={styles.slotIntro}>
        <p className={styles.eyebrow}>Slots</p>
        <p>Up to {maxSlots}. Mix asset types freely; Kosh lines up their cash flows.</p>
      </div>
      {slots.length === 0 ? (
        <div className={styles.slot} style={{ ["--cmp-slot-color" as string]: "transparent" }}>
          <span className={styles.slotMeta}>No holdings chosen yet — use Add.</span>
        </div>
      ) : (
        slots.map((slot) => (
          <div key={slot.id} className={styles.slot} style={{ ["--cmp-slot-color" as string]: slot.color }}>
            <CompareSlotLogo logoKey={slot.logoKey} monogram={slot.monogram} name={slot.name} />
            <span className={styles.slotText}>
              <b className={styles.slotName} title={slot.name}>{slot.name}</b>
              <span className={styles.slotMeta}>{slot.symbol} · {slot.descriptor}</span>
            </span>
            <Link href={slot.removeHref} className={styles.remove} aria-label={`Remove ${slot.name}`}>×</Link>
          </div>
        ))
      )}
      <details className={styles.add}>
        <summary>+ ADD</summary>
        <form method="get" className={styles.picker}>
          <p className={styles.eyebrow}>Pick {2}–{maxSlots} holdings</p>
          {candidates.length === 0 ? (
            <p className={styles.slotMeta}>Nothing owned yet. Add a holding first.</p>
          ) : (
            candidates.map((one) => (
              <label key={one.id} className={styles.pickOption}>
                <input type="checkbox" name="ids" value={one.id} defaultChecked={one.selected} />
                <span>
                  {one.symbol} — {one.name}
                  <small>{one.descriptor}</small>
                </span>
              </label>
            ))
          )}
          {rangeKey !== "held" && <input type="hidden" name="range" value={rangeKey} />}
          {viewKey !== "returns" && <input type="hidden" name="view" value={viewKey} />}
          <button type="submit" className={styles.cta}>Compare</button>
        </form>
      </details>
    </section>
  );
}
