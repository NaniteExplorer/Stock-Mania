import type { ReactNode } from "react";
import { Page } from "../../../components/ui/page-shell";
import { Banner } from "../../../components/ui/banner";
import type { ActivityView } from "./activity-model";
import { ActivityGrid } from "./activity-grid";
import { ActivityFeedControls, ActivitySummaryStrip, type ActivityFeedControlsModel } from "./_components/activity-feed-controls";
import { ACTIVITY_COPY } from "./_model/activity-copy";
import styles from "./activity.module.css";

export const EMPTY_TEXT = "Nothing has changed yet. Edits, removals and imports appear here, and can be undone for 30 days.";

function ActivityHeader() {
  return (
    <header className={styles.header}>
      <p className={styles.eyebrow}>{ACTIVITY_COPY.eyebrow}</p>
      <h1 className={styles.headline}>{ACTIVITY_COPY.headline}</h1>
      <p className={styles.lead}>{ACTIVITY_COPY.lead}</p>
    </header>
  );
}

/**
 * Rows grouped by request under day headings, newest first (DESIGN §9e), as one
 * keyboard grid (§6.1). `actions` renders each row's verbs on the server; the grid
 * places them and reaches them by key. `feed` adds the summary, range and source
 * controls; without it the list renders alone.
 */
export function ActivityScreen({ view, actions, feed }: { view: ActivityView; actions: (requestId: string) => ReactNode; feed?: ActivityFeedControlsModel }) {
  const verbs = Object.fromEntries(view.days.flatMap((day) => day.rows.map((row) => [row.requestId, actions(row.requestId)])));
  return <Page>
    <div className={styles.root}>
      <ActivityHeader />
      {feed && <ActivitySummaryStrip summary={feed.summary} />}
      {feed && <ActivityFeedControls model={feed} />}
      {view.redoNotice && <Banner tone="warning" title="Redo is no longer available"><p>{view.redoNotice}</p></Banner>}
      <ActivityGrid days={view.days} total={view.total} redoNotice={view.redoNotice} verbs={verbs} />
      <footer className={styles.footer}>
        <p className={styles.hint}>{ACTIVITY_COPY.lockedNote}</p>
        <p className={styles.hint}>{view.windowNote}</p>
      </footer>
    </div>
  </Page>;
}

export function ActivityEmpty() {
  return <Page>
    <div className={styles.root}>
      <ActivityHeader />
      <p className={styles.empty}>{EMPTY_TEXT}</p>
    </div>
  </Page>;
}
