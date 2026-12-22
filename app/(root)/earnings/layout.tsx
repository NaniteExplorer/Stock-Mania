import type { ReactNode } from "react";
import { EarningsTabs } from "./earnings-tabs";
import styles from "./earnings.module.css";

/** Earnings hub shell: one tab bar over Overview, Career, Journal and Income (earnings-hub.md). */
export default function EarningsLayout({ children }: { children: ReactNode }) {
  return <div className={styles.hub}>
    <div className={styles.tabs}><EarningsTabs /></div>
    {children}
  </div>;
}
