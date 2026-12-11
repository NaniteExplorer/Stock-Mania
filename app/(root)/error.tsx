"use client";

import s from "@/ui/states/states.module.css";

export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <section className={s.block} role="alert">
      <span className={s.eyebrow}>Something went wrong</span>
      <h1 className={s.title}>This view could not be synchronized</h1>
      <p className={s.body}>Your saved data is unchanged. Check the connection and retry this view.</p>
      {error.digest && <p className={s.mono}>Reference {error.digest}</p>}
      <div className={s.actions}>
        <button type="button" onClick={reset} className={s.cta}>Retry</button>
      </div>
    </section>
  );
}
