"use client";

import { useState } from "react";
import styles from "./holding.module.css";

/**
 * The company / fund logo, or our own initials tile when there is none.
 * `logoKey` is a curated key (holding.md D-H2); a 404 from the route falls back.
 */
export default function InstrumentLogoMark({ logoKey, monogram, name }: { logoKey: string | null; monogram: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (!logoKey || failed) {
    return <span className={styles.monogram} aria-hidden="true">{monogram}</span>;
  }
  return (
    <span className={styles.logo}>
      {/* eslint-disable-next-line @next/next/no-img-element -- same-origin cached proxy, tiny icon */}
      <img src={`/api/logo/instrument-${logoKey}`} alt={`${name} logo`} width={34} height={34} onError={() => setFailed(true)} />
    </span>
  );
}
