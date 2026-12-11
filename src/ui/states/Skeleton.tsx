import s from "./states.module.css";

/**
 * The one CRED loading skeleton for every `loading.tsx` under `(root)`.
 * Square bones on --pop-surface-1/2, hairline frames, shimmer off under reduced motion.
 */
export function WorkspaceSkeleton({
  label = "Loading",
  layout = "dashboard",
}: {
  label?: string;
  /** dashboard: title + two panels + four tiles; list: title + tiles + rows. */
  layout?: "dashboard" | "list";
}) {
  return (
    <div className={s.skeleton} role="status" aria-live="polite" aria-label={label}>
      <div className={s.boneTitle} />
      {layout === "dashboard" ? (
        <>
          <div className={s.skelRowSplit}>
            <div className={s.bonePanel} />
            <div className={s.bonePanel} />
          </div>
          <div className={s.skelRowQuad}>
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className={s.boneTile} />
            ))}
          </div>
        </>
      ) : (
        <>
          <div className={s.skelRowQuad}>
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className={s.boneTile} />
            ))}
          </div>
          <div className={s.skelRow}>
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className={s.boneLine} />
            ))}
          </div>
        </>
      )}
      <span className="sr-only">Loading…</span>
    </div>
  );
}

/**
 * One decorative CRED bone — drop-in for the library Skeleton inside per-segment
 * loading screens (keeps each segment's own sizing classes). Put the accessible
 * status on the containing region.
 */
export function Bone({ className }: { className?: string }) {
  return <span aria-hidden="true" className={[s.boneBlock, className].filter(Boolean).join(" ")} />;
}
