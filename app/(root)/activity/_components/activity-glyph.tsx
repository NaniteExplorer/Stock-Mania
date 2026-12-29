import type { ActivityRowSource } from "../_model/activity-feed-filter";

const PATHS: Readonly<Record<ActivityRowSource | "lock", readonly string[]>> = {
  you: ["M4 20h4L19 9l-4-4L4 16z"],
  wallet: ["M21 12a9 9 0 1 1-3-6.7L21 8", "M21 3v5h-5"],
  settings: ["M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z", "M12 2v3M12 19v3M2 12h3M19 12h3"],
  other: ["M12 5v14M5 12h14"],
  lock: ["M5 11h14v10H5z", "M8 11V7a4 4 0 0 1 8 0v4"],
};

/** Stroke glyph for a row's source tile or the Wallet lock. Decorative: the text beside it carries the meaning. */
export function ActivityGlyph({ kind, size = 17 }: { kind: ActivityRowSource | "lock"; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" focusable="false">
      {PATHS[kind].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}
