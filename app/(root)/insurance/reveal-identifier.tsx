"use client";

import * as React from "react";
import { maskIdentifier } from "@/core/mask";
import { Button } from "../../../components/ui/button";
import styles from "./insurance.module.css";

/** An identifier masked by default; the owner can reveal it on the policy page only. */
export function RevealIdentifier({ value }: { value: string }) {
  const [shown, setShown] = React.useState(false);
  return <span className={styles.reveal}>
    <span className={styles.figure}>{shown ? value : maskIdentifier(value)}</span>
    <Button type="button" variant="ghost" size="sm" aria-pressed={shown} onClick={() => setShown((s) => !s)}>{shown ? "Hide" : "Reveal"}</Button>
  </span>;
}
