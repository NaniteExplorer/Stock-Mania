"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "../../../../components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "../../../../components/ui/dialog";
import type { WorthLineKind } from "../_model/liquidity-bucket-builder";
import { ReallocationDialog } from "./reallocation-dialog";
import styles from "./worth.module.css";

export interface LiquidityBucketSheetLine {
  readonly key: string;
  readonly kind: WorthLineKind;
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly value: string;
  readonly reallocateHref: string;
}

/**
 * A liquidity-bucket card that opens a read-only sheet listing its lines (URL `?panel=X`).
 * Each line's Reallocate opens the reallocation dialog (URL `&reallocate=<kind>:<id>`), nested in the sheet.
 */
export function LiquidityBucketSheet({ open, openHref, closeHref, trigger, title, summary, lines, reallocation, className }: {
  open: boolean;
  openHref: string;
  closeHref: string;
  trigger: React.ReactNode;
  title: string;
  summary: React.ReactNode;
  lines: readonly LiquidityBucketSheetLine[];
  reallocation: { kind: WorthLineKind; id: string } | null;
  className?: string;
}) {
  const router = useRouter();
  const [isOpen, setOpen] = React.useState(open);
  const [seen, setSeen] = React.useState(open);
  if (seen !== open) { setSeen(open); setOpen(open); }
  const change = (next: boolean) => {
    setOpen(next);
    if (next) router.push(openHref, { scroll: false });
    else router.replace(closeHref, { scroll: false });
  };
  const target = reallocation ? lines.find((line) => line.kind === reallocation.kind && line.id === reallocation.id) ?? null : null;
  return <Dialog open={isOpen} onOpenChange={change}>
    <DialogTrigger className={className}>{trigger}</DialogTrigger>
    <DialogContent variant="sheet">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{summary}</DialogDescription>
      </DialogHeader>
      {lines.length === 0 ? <p className={styles.muted}>Nothing here yet.</p> : (
        <ul className={styles.sheetList}>
          {lines.map((line) => (
            <li key={line.key} className={styles.sheetRow}>
              <span className={styles.sheetName}>
                <span className={styles.lineName}>{line.name}</span>
                <span className={styles.lineNote}>{line.note}</span>
              </span>
              <span className={styles.lineValue}>{line.value}</span>
              <Button type="button" size="xs" variant="outline" aria-label={`Reallocate ${line.name}`}
                onClick={() => router.push(line.reallocateHref, { scroll: false })}>Reallocate</Button>
            </li>
          ))}
        </ul>
      )}
      {target && <ReallocationDialog key={target.key} kind={target.kind} id={target.id} name={target.name}
        onClose={(changed) => { router.replace(openHref, { scroll: false }); if (changed) router.refresh(); }} />}
    </DialogContent>
  </Dialog>;
}
