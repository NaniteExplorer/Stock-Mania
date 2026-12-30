"use client";

import { useState } from "react";
import styles from "./compare.module.css";

/**
 * The slot's company / fund logo through the shared `/api/logo` proxy, or our
 * own initials tile when there is no curated key or the proxy returns a miss.
 */
export function CompareSlotLogo({ logoKey, monogram }: { logoKey: string | null; monogram: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (!logoKey || failed) {
    return <span className={styles.monogram} aria-hidden="true">{monogram}</span>;
  }
  return (
    <span className={styles.logo}>
      {/* eslint-disable-next-line @next/next/no-img-element -- same-origin cached proxy, tiny icon */}
      <img src={`/api/logo/instrument-${logoKey}`} alt="" width={40} height={40} onError={() => setFailed(true)} />
    </span>
  );
}
