import Link from "next/link";
import {
  ACTIVITY_RANGES,
  ACTIVITY_SOURCES,
  ActivityFeedQueryParser,
  type ActivityFeedQuery,
  type ActivityFeedSummary,
  type ActivitySource,
} from "../_model/activity-feed-filter";
import { ACTIVITY_COPY } from "../_model/activity-copy";
import styles from "../activity.module.css";

/** Everything the feed controls render: the parsed query plus counts over the range. */
export interface ActivityFeedControlsModel {
  readonly query: ActivityFeedQuery;
  readonly counts: Readonly<Record<ActivitySource, number>>;
  readonly summary: ActivityFeedSummary;
}

const RANGE_LABEL = { today: "Today", "7d": "7D", "30d": "30D" } as const;
const SOURCE_LABEL: Readonly<Record<ActivitySource, string>> = { all: "All", you: "By you", wallet: "Wallet", settings: "Settings" };
const PARSER = new ActivityFeedQueryParser();

/** Summary strip over the selected range (all sources). */
export function ActivitySummaryStrip({ summary }: { summary: ActivityFeedSummary }) {
  const cells: readonly (readonly [string, string])[] = [
    ["Changes in range", String(summary.changes)],
    ["Undoable", String(summary.undoable)],
    ["Wallet-locked", String(summary.locked)],
    ["Last change", summary.lastChange ?? "—"],
  ];
  return (
    <dl className={styles.summary}>
      {cells.map(([label, value]) => (
        <div key={label} className={styles.summaryCell}>
          <dt className={styles.eyebrowSmall}>{label}</dt>
          <dd className={label === "Last change" ? styles.summaryText : styles.summaryFigure}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Time segments, the custom date form (GET, so it is a plain URL), and source tabs with counts. */
export function ActivityFeedControls({ model }: { model: ActivityFeedControlsModel }) {
  const { query, counts } = model;
  return (
    <div className={styles.controls}>
      <div className={styles.rangeRow}>
        <nav aria-label="Time range" className={styles.segments}>
          {ACTIVITY_RANGES.map((range) => (
            <Link key={range} href={PARSER.href(query, { range })} className={styles.segment}
              aria-current={query.range === range ? "page" : undefined}>{RANGE_LABEL[range]}</Link>
          ))}
        </nav>
        <form method="get" action="/activity" className={styles.dates} aria-label="Custom date range">
          {query.source !== "all" && <input type="hidden" name="source" value={query.source} />}
          <label className={styles.dateField}>
            <span className={styles.eyebrowSmall}>From</span>
            <input type="date" name="from" defaultValue={query.from} min={query.windowStart} max={query.today} className={styles.dateInput} />
          </label>
          <label className={styles.dateField}>
            <span className={styles.eyebrowSmall}>To</span>
            <input type="date" name="to" defaultValue={query.to} min={query.windowStart} max={query.today} className={styles.dateInput} />
          </label>
          <button type="submit" className={styles.ghost} aria-pressed={query.range === "custom"}>Apply</button>
        </form>
      </div>
      <p className={styles.hint}>{query.clamped ? ACTIVITY_COPY.clampedNote : ACTIVITY_COPY.clampNote}</p>
      <nav aria-label="Source" className={styles.tabs}>
        {ACTIVITY_SOURCES.map((source) => (
          <Link key={source} href={PARSER.href(query, { source })} className={styles.tab}
            aria-current={query.source === source ? "page" : undefined}>
            {SOURCE_LABEL[source]} <span className={styles.tabCount}>{counts[source]}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
