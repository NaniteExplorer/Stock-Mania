"use client";

import * as React from "react";
import { findEmployerPreset, logoUrl, monogram } from "./presets";
import styles from "./employer-logo.module.css";

/**
 * Square employer mark: the domain's favicon via Google's favicon service, else a
 * monogram tile. Nothing is stored or bundled. Decorative: the name is always beside it.
 */
export function EmployerLogo({ name, domain, size = 24 }: { name: string; domain?: string | null; size?: number }) {
  const resolved = domain ?? findEmployerPreset(name)?.domain ?? "";
  const url = logoUrl(resolved);
  const [failed, setFailed] = React.useState(false);
  if (!url || failed) return <span className={styles.mono} data-size={size} aria-hidden="true">{monogram(name)}</span>;
  // eslint-disable-next-line @next/next/no-img-element -- a 64px favicon; next/image would need remotePatterns for no gain
  return <img className={styles.logo} src={url} alt="" width={size} height={size} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
}
