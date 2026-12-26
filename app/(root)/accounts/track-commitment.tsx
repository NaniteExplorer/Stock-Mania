"use client";

import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { FormModal } from "@/components/ui/form-modal";
import type { ActionState } from "@/ui/action-state";
import { createCommitmentAction } from "../commitments/actions";
import AddCommitmentForm from "../commitments/add-commitment-form";
import type { CommitmentDraft } from "./recurring-commitment";

/**
 * Confirmed here rather than by the modal: the save refreshes the row to
 * "In commitments", which removes the modal before it could show its toast.
 */
async function save(previous: ActionState | null, data: FormData): Promise<ActionState> {
  const result = await createCommitmentAction(previous, data);
  if (!result.ok) return result;
  toast.success(result.message || "Commitment added");
  return { ...result, message: "" };
}

export function TrackCommitment({ label, draft }: { label: string; draft: CommitmentDraft }) {
  const anchor = useRef<HTMLSpanElement>(null);
  // The save swaps this for "In commitments", so keyboard focus moves there instead of being dropped.
  useEffect(() => {
    const cell = anchor.current?.parentElement?.parentElement;
    return () => {
      setTimeout(() => {
        if (document.activeElement === document.body) cell?.querySelector<HTMLElement>('a[href="/commitments"]')?.focus();
      }, 50);
    };
  }, []);
  return <span ref={anchor}><FormModal label="Track" triggerLabel={`Track ${label} as a commitment`} variant="ghost" title="Add as a commitment"
    description="Check the details. Skip loan EMIs, SIPs and insurance premiums: they are counted elsewhere.">
    <AddCommitmentForm action={save} defaults={draft} />
  </FormModal></span>;
}
