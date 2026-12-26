"use client";

import * as React from "react";
import { maskIdentifier } from "@/core/mask";
import { Button } from "@/components/ui/button";
import styles from "../family.module.css";

/** Document reference masked by default; revealable here only, never in masked mode. */
export function RevealRef({ value, masked }: { value: string; masked: boolean }) {
  const [shown, setShown] = React.useState(false);
  return <span className={styles.actions}>
    <span className={styles.figure}>{shown && !masked ? value : maskIdentifier(value)}</span>
    {!masked && <Button type="button" variant="ghost" size="sm" aria-pressed={shown} onClick={() => setShown((s) => !s)}>{shown ? "Hide" : "Reveal"}</Button>}
  </span>;
}
