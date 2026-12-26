"use client";

import * as React from "react";
import { useReportToModal } from "./form-modal-context";

/**
 * Submits a form to a `useActionState` dispatcher without React 19's automatic
 * reset.
 *
 * `<form action={formAction}>` is reset by React after every action, failures
 * included, so a refused save wiped what the user typed and left the field
 * errors pointing at empty inputs. Spread the result onto the `<form>` instead
 * of `action=`: the form is submitted by hand (keeping the pressed button's
 * `name`/`value`) and reset only when a new state arrives with `ok === true` —
 * the same contract as {@link ActionForm}.
 *
 * Pass an existing `onSubmit` to have it run first; if it calls
 * `preventDefault()` the action is not dispatched.
 */
export function useKeptForm(
  formAction: (data: FormData) => void,
  state: unknown,
  onSubmit?: (event: React.FormEvent<HTMLFormElement>) => void,
): { ref: React.RefObject<HTMLFormElement | null>; onSubmit: (event: React.FormEvent<HTMLFormElement>) => void } {
  const ref = React.useRef<HTMLFormElement | null>(null);
  const seen = React.useRef<unknown>(state);

  // Inside a FormModal a save also closes the modal.
  const modal = useReportToModal(state);

  React.useEffect(() => {
    if (state === seen.current) return;
    seen.current = state;
    if (state && typeof state === "object" && (state as { ok?: unknown }).ok === true) {
      ref.current?.reset();
    }
  }, [state]);

  const handleSubmit = React.useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      onSubmit?.(event);
      if (event.defaultPrevented) return;
      event.preventDefault();
      const pressed = (event.nativeEvent as SubmitEvent).submitter;
      const data = new FormData(event.currentTarget, pressed instanceof HTMLElement ? pressed : null);
      modal?.setBusy(true);
      React.startTransition(() => formAction(data));
    },
    [formAction, onSubmit, modal],
  );

  return { ref, onSubmit: handleSubmit };
}
