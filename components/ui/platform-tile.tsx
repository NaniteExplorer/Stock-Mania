import Link from "next/link";
import type { ReactNode } from "react";
import styles from "./platform-tile.module.css";

function PlatformTileGrid({ label, children }: { label: string; children: ReactNode }) {
  return <nav aria-label={label}><div className={styles.grid}>{children}</div></nav>;
}

type Tone = "gain" | "loss" | "neutral";

/**
 * One platform as a selectable tile: mark, name, meta, value, invested and gain.
 * Gain/loss always carries its sign in the text — colour is never the only cue.
 */
function PlatformTile({ href, current, mark, name, meta, value, invested, gain, gainTone, warning }: {
  href: string; current: boolean; mark: ReactNode; name: string; meta: string;
  value: string; invested: string; gain: string; gainTone: Tone; warning?: string;
}) {
  return <Link href={href} scroll={false} className={styles.tile} aria-current={current ? "true" : undefined}>
    <span className={styles.head}>{mark}<span><span className={styles.name}>{name}</span><span className={styles.meta}> · {meta}</span></span></span>
    <span className={styles.value}>{value}</span>
    <span className={styles.row}><span>Invested {invested}</span><span className={gainTone === "neutral" ? undefined : styles[gainTone]}>{gain}</span></span>
    {warning && <span className={styles.warn}>{warning}</span>}
  </Link>;
}

export { PlatformTile, PlatformTileGrid };
