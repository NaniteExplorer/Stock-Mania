import * as React from "react";

/**
 * How a form tells the {@link FormModal} around it that it is saving or has saved.
 * Null outside a modal, so every form also works in a page.
 */
export interface FormModalApi {
  /** While busy the modal cannot be dismissed: the user must see how the save ended. */
  setBusy(busy: boolean): void;
  /** Close the modal; `message` is confirmed in a toast. */
  saved(message?: string): void;
}

export const FormModalContext = React.createContext<FormModalApi | null>(null);

/**
 * Report every new action state. A refusal, or a save that carries a warning, stays open to be read.
 * Pass `pending` from a form that does not submit through `useKeptForm` or `ActionForm`.
 */
export function useReportToModal(state: unknown, options: { quiet?: boolean; pending?: boolean } = {}): FormModalApi | null {
  const modal = React.useContext(FormModalContext);
  const seen = React.useRef<unknown>(state);
  const quiet = options.quiet ?? false;
  React.useEffect(() => {
    if (state === seen.current) return;
    seen.current = state;
    if (!modal) return;
    modal.setBusy(false);
    const result = savedResult(state);
    if (result) modal.saved(quiet ? undefined : result.message);
  }, [state, modal, quiet]);
  // A save can refresh the page and replace the form before the effect above runs.
  React.useEffect(() => () => modal?.setBusy(false), [modal]);
  const pending = options.pending;
  React.useEffect(() => {
    if (modal && pending !== undefined) modal.setBusy(pending);
  }, [modal, pending]);
  return modal;
}

/** The success a modal may close on, or null. Exported for tests. */
export function savedResult(state: unknown): { message?: string } | null {
  if (!state || typeof state !== "object") return null;
  const { ok, warning, message } = state as { ok?: unknown; warning?: unknown; message?: unknown };
  if (ok !== true || warning) return null;
  return { message: typeof message === "string" && message ? message : undefined };
}
