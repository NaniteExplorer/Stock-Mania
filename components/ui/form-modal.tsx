"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { Button } from "./button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./dialog";
import { FormModalContext, type FormModalApi } from "@/ui/form-modal-context";
import shell from "@/ui/shell/shell.module.css";
import styles from "./form-modal.module.css";

type ButtonProps = React.ComponentProps<typeof Button>;

/**
 * A data-entry form behind a button: pages show what is recorded, and entry fields
 * appear only when asked for (calmer-ui-and-feature-gaps.md, "Calm pass").
 *
 * The form reports through {@link FormModalContext}: a save closes the modal with a
 * toast, a refusal keeps it open with the typed values. A click outside never
 * discards a draft, and nothing dismisses the modal while a save is running.
 *
 * `id` makes it linkable: any `#id` link on the page, or arriving with that hash,
 * opens it. `closeHref` is where to go on close when the URL is what opened it.
 */
export function FormModal({ label, title, description, children, id, add = false, defaultOpen = false, closeOnSave = true, closeHref, variant = "outline", size = "sm", triggerLabel }: {
  label: string;
  title: string;
  /** One short line. Rules and method belong in a field hint or an (i). */
  description?: string;
  children: React.ReactNode;
  id?: string;
  /** Shows the plus glyph. */
  add?: boolean;
  defaultOpen?: boolean;
  /** False for a form whose result is read inside the modal. */
  closeOnSave?: boolean;
  closeHref?: string;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  /** Accessible name when `label` alone is ambiguous, e.g. one button per row. */
  triggerLabel?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(defaultOpen);
  const busy = React.useRef(false);
  const bodyRef = React.useRef<HTMLDivElement>(null);

  const close = React.useCallback(() => {
    busy.current = false;
    setOpen(false);
    if (closeHref) router.replace(closeHref, { scroll: false });
  }, [closeHref, router]);

  const api = React.useMemo<FormModalApi>(() => ({
    setBusy: (value) => { busy.current = value; },
    saved: (message) => {
      if (!closeOnSave) return;
      if (message) toast.success(message);
      close();
    },
  }), [close, closeOnSave]);

  React.useEffect(() => {
    if (!id) return;
    const frame = window.location.hash === `#${id}` ? requestAnimationFrame(() => {
      // The hash is spent once it opens the modal; left in place, a remount or reload would reopen it.
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      setOpen(true);
    }) : 0;
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (!link || link.hash !== `#${id}` || link.pathname !== window.location.pathname || link.search !== window.location.search) return;
      event.preventDefault();
      setOpen(true);
    };
    document.addEventListener("click", onClick, true);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("click", onClick, true); };
  }, [id]);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (next) setOpen(true); else if (!busy.current) close(); }}>
        <DialogTrigger asChild>
          <Button type="button" variant={variant} size={size} aria-label={triggerLabel}>
            {add && <Plus className="h-3.5 w-3.5" aria-hidden="true" />}
            {label}
          </Button>
        </DialogTrigger>
      <DialogContent className={`${shell.popTokens} ${styles.modal}`} onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => { if (pickerOpen(bodyRef.current)) event.preventDefault(); }}
        {...(description ? {} : { "aria-describedby": undefined })}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <FormModalContext.Provider value={api}>
          <div ref={bodyRef} className={styles.body}>{children}</div>
        </FormModalContext.Provider>
      </DialogContent>
    </Dialog>
  );
}

/** Radix hears Escape before the field does, so an open calendar or picker must be asked first: it closes, the draft stays. */
function pickerOpen(body: HTMLElement | null): boolean {
  return body?.querySelector('[role="combobox"][aria-expanded="true"]') != null;
}
