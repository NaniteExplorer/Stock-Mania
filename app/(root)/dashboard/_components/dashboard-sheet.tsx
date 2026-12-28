"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Dialog, DialogContent, DialogTrigger } from "../../../../components/ui/dialog";

/**
 * A card that opens a sheet, with the open state held in the URL (`?panel=<key>`).
 * Opening pushes a history entry (Back closes); closing replaces it without the key.
 * The trigger is a Radix trigger, so focus returns to the card on close. The card
 * and the sheet body are server-rendered and passed in.
 */
export function DashboardSheet({ open, openHref, closeHref, trigger, children, className }: {
  open: boolean;
  openHref: string;
  closeHref: string;
  trigger: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const router = useRouter();
  const [isOpen, setOpen] = React.useState(open);
  // Follow the URL when it changes (Back, reload) — adjusted during render, not in an effect.
  const [seen, setSeen] = React.useState(open);
  if (seen !== open) { setSeen(open); setOpen(open); }
  const change = (next: boolean) => {
    setOpen(next);
    if (next) router.push(openHref, { scroll: false });
    else router.replace(closeHref, { scroll: false });
  };
  return <Dialog open={isOpen} onOpenChange={change}>
    <DialogTrigger className={className}>{trigger}</DialogTrigger>
    <DialogContent variant="sheet">{children}</DialogContent>
  </Dialog>;
}
