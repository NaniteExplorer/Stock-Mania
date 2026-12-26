import { dayLabel } from "./format";

/**
 * The maturity ladder.
 *
 * A row per deposit, positioned along a shared timeline from today to the furthest
 * maturity. The visual claim is about *sequence and spacing* — which deposit frees
 * money up first, and how far apart the rungs are — which a table of dates gives
 * only if you do the subtraction yourself.
 *
 * Every value arrives pre-formatted (`value` is already a rupee figure): `Money` is a class and cannot cross into a
 * component's props, and a number would be a float. The only arithmetic here is
 * positioning.
 */
export default function MaturityLadder({
  rungs,
  today,
}: {
  rungs: readonly { label: string; maturesOn: string; days: number; value: string }[];
  today: string;
}) {
  const horizon = Math.max(1, ...rungs.map((rung) => rung.days));

  return (
    <div className="space-y-3">
      {rungs.map((rung) => {
        const position = Math.max(2, Math.min(100, (rung.days / horizon) * 100));
        return (
          <div key={`${rung.label}-${rung.maturesOn}`}>
            <div className="mb-1 flex items-baseline justify-between gap-3 text-xs">
              <span className="truncate text-[10px] font-semibold uppercase tracking-[0.12em] text-(--fg-secondary)">{rung.label}</span>
              <span className="tabular-nums shrink-0 text-(--fg-muted)">
                {dayLabel(rung.maturesOn)} · {rung.value}
              </span>
            </div>
            {/* SVG geometry attributes size the bar, so no inline style is needed (F.7). */}
            <svg className="h-1 w-full" aria-hidden>
              <rect x="0" y="0" width="100%" height="100%" className="fill-(--border)" />
              <rect x="0" y="0" width={`${position}%`} height="100%" className="fill-(--fg-secondary)" />
            </svg>
          </div>
        );
      })}
      <div className="flex justify-between text-xs text-(--fg-muted)">
        <span className="tabular-nums">Today, {dayLabel(today)}</span>
        <span>{horizon} days out</span>
      </div>
    </div>
  );
}
