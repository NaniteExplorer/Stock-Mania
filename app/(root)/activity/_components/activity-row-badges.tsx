import Link from "next/link";
import { ACTIVITY_COPY } from "../_model/activity-copy";
import { ActivityGlyph } from "./activity-glyph";
import styles from "../activity.module.css";

/** In place of Undo/Redo on a Wallet-synced row (RULES §11.5): a lock and its label, no buttons. */
export function ActivityLockedSource() {
  return <div className={styles.verbs}>
    <span className={styles.locked}><ActivityGlyph kind="lock" size={13} />{ACTIVITY_COPY.lockedLabel}</span>
  </div>;
}

/** A class B (Settings) row: its reason, and a link to where the setting lives. */
export function ActivitySettingsLink({ reasonId, reason }: { reasonId: string; reason: string }) {
  return <div className={styles.verbs}>
    <Link href="/settings" className={styles.ghost} aria-describedby={reasonId}>Settings</Link>
    <span id={reasonId} className={styles.reason}>{reason}</span>
  </div>;
}
