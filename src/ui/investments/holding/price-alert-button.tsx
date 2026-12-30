"use client";
import { useId, useState } from "react";
import styles from "./holding.module.css";

/** Mockup "Set price alert". No alert store exists yet, so a click explains that instead of pretending to save. */
export default function PriceAlertButton({ reason }: { reason: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span className={styles.alertWrap}>
      <button type="button" className={styles.ghostLg} aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        Set price alert
      </button>
      <span id={id} role="status" className={styles.status} hidden={!open}>
        Price alerts are not stored yet: {reason}. Nothing was saved.
      </span>
    </span>
  );
}
