"use client";

import * as React from "react";
import { toast } from "sonner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../../components/ui/table";
import { useTableKeyboard } from "../../../components/ui/use-table-keyboard";
import { CONTROL_ACTIVATION_KEYS, isRowControlTarget, type KeyTarget } from "../../../components/ui/table-keyboard";
import type { ActivityDayView } from "./activity-model";
import { ACTIVITY_KEY_REFUSALS, activityTableRows, redoTarget, undoTarget } from "./activity-keyboard";
import { ActivityFeedFilter } from "./_model/activity-feed-filter";
import { ACTIVITY_COPY } from "./_model/activity-copy";
import { ActivityGlyph } from "./_components/activity-glyph";
import styles from "./activity.module.css";

/** A verb the keyboard asked one row to perform; `nonce` makes a repeat press a new request. */
export interface ActivityCommand {
  readonly requestId: string;
  readonly verb: "undo" | "redo";
  readonly nonce: number;
}

/**
 * How the grid reaches a row's own verbs. `RowActions` reads it: `undo` opens that row's
 * inline confirmation with focus on its Undo button, `redo` submits its Redo form. The
 * keyboard therefore adds no mutation path; it presses the controls already there.
 */
export const ActivityCommandContext = React.createContext<{
  command: ActivityCommand | null;
  returnFocus: () => void;
}>({ command: null, returnFocus: () => {} });

const BINDINGS: readonly (readonly [string, string])[] = [
  ["↑ ↓ · Home End", "Move between changes"],
  ["Enter", "Move to the change's Undo / Redo"],
  ["Ctrl+Z", "Undo the newest undoable change (asks first)"],
  ["Ctrl+Y", "Redo the change this session can redo"],
  ["Esc", "Leave the table"],
];

const FEED = new ActivityFeedFilter();

/**
 * The Activity list as one keyboard grid (DESIGN §9e, §6.1): one tab stop, day headings
 * as heading rows, columns Time · What happened · Class · Records · Undo/Redo. On a
 * phone each row stacks into a tile, title and action. A search box narrows the rows
 * shown; the keys act on what is visible. `verbs` are the rows' `RowActions`, rendered
 * by the server page and placed here.
 */
export function ActivityGrid({
  days: allDays,
  total,
  redoNotice,
  verbs,
}: {
  days: readonly ActivityDayView[];
  total: number;
  redoNotice: string | null;
  verbs: Readonly<Record<string, React.ReactNode>>;
}) {
  const [search, setSearch] = React.useState("");
  const days = React.useMemo(() => FEED.search(allDays, search), [allDays, search]);
  const rows = React.useMemo(() => activityTableRows(days), [days]);
  const undo = undoTarget(days);
  const redo = redoTarget(days, redoNotice);
  const [command, setCommand] = React.useState<ActivityCommand | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [help, setHelp] = React.useState(false);
  const gridRef = React.useRef<HTMLTableElement>(null);
  const nonce = React.useRef(0);
  const shown = days.reduce((sum, day) => sum + day.rows.length, 0);

  const refuse = React.useCallback((reason: string) => {
    setNotice(reason);
    toast(reason);
  }, []);
  const send = (verb: ActivityCommand["verb"], requestId: string | null) => {
    if (requestId) setCommand({ requestId, verb, nonce: ++nonce.current });
  };

  const keyboard = useTableKeyboard({
    idPrefix: "activity",
    rows,
    filtered: false,
    undo: undo.availability,
    redo: redo.availability,
    onEdit: () => refuse(ACTIVITY_KEY_REFUSALS.edit),
    onRemove: () => refuse(ACTIVITY_KEY_REFUSALS.remove),
    onUndo: () => send("undo", undo.requestId),
    onRedo: () => send("redo", redo.requestId),
    onOpen: (id) => {
      const row = document.getElementById(keyboard.rowId(id));
      row?.querySelector<HTMLElement>("button:not([disabled]), a[href]")?.focus();
    },
    onHelp: () => setHelp((open) => !open),
    onRefuse: (_verb, reason) => toast(reason),
  });

  const onKeyDown = (event: React.KeyboardEvent<HTMLTableElement>) => {
    // Space / Enter on a row control are left to the control by `useTableKeyboard` (Batch 5);
    // the notice survives them, as before.
    if (!(CONTROL_ACTIVATION_KEYS.has(event.key) && isRowControlTarget(event.target as unknown as KeyTarget, event.currentTarget))) setNotice(null);
    keyboard.gridProps.onKeyDown(event);
  };
  const context = React.useMemo(() => ({ command, returnFocus: () => gridRef.current?.focus() }), [command]);

  let index = -1;
  return (
    <ActivityCommandContext.Provider value={context}>
      <span className={styles.srOnly} {...keyboard.liveRegionProps}>{notice ?? keyboard.announcement}</span>
      <div className={styles.listHead}>
        <h2 className={styles.listTitle}>{total} {total === 1 ? "change" : "changes"}</h2>
        <label className={styles.search}>
          <span className={styles.srOnly}>Search changes</span>
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
            placeholder="Search changes" className={styles.searchInput} autoComplete="off" />
        </label>
      </div>
      {search && <p className={styles.hint} aria-live="polite">{shown === 0 ? ACTIVITY_COPY.emptySearch : `${shown} of ${total} shown`}</p>}
      {total === 0 && <p className={styles.empty}>{ACTIVITY_COPY.emptyRange}</p>}
      {help && (
        <section aria-label="Keyboard bindings for Activity" className={styles.help}>
          <dl>
            {BINDINGS.map(([keys, effect]) => (
              <div key={keys}><dt>{keys}</dt><dd>{effect}</dd></div>
            ))}
          </dl>
        </section>
      )}
      <Table
        ref={gridRef}
        {...keyboard.gridProps}
        onKeyDown={onKeyDown}
        aria-label="Activity, newest first. Ctrl+Z undoes, Ctrl+Y redoes, ? lists every key."
        className={styles.grid}
      >
        <TableHeader className={styles.srHead}>
          <TableRow>
            <TableHead>Time</TableHead>
            <TableHead>What happened</TableHead>
            <TableHead>Class</TableHead>
            <TableHead>Records</TableHead>
            <TableHead>Undo / Redo</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className={styles.body}>
          {days.map((day) => {
            const heading = rows[++index];
            return (
              <React.Fragment key={day.heading}>
                <TableRow {...keyboard.rowProps(heading, index)} className={styles.dayRow}>
                  <TableHead scope="colgroup" colSpan={5}>{day.heading}</TableHead>
                </TableRow>
                {day.rows.map((row) => {
                  const at = ++index;
                  const source = row.source ?? "you";
                  return (
                    <TableRow key={row.requestId} {...keyboard.rowProps(rows[at], at)} data-request={row.requestId}
                      data-locked={row.sourceOwned ? "" : undefined} className={styles.item}
                      data-state={keyboard.selected.includes(row.requestId) ? "selected" : undefined}>
                      <TableCell className={styles.time}>{row.time}</TableCell>
                      <TableCell className={styles.whatCell}>
                        <span className={styles.tile}><ActivityGlyph kind={source} /></span>
                        <span className={styles.whatText}>
                          <span className={styles.what}>{row.what}</span>
                          <span className={styles.meta}>{row.time} · {row.sourceLabel ?? row.who} · {row.records}</span>
                        </span>
                      </TableCell>
                      <TableCell className={styles.classCell}>
                        <span className={styles.tag} data-source={source}>{row.sourceLabel ?? row.classLabel}</span>
                        <span className={styles.srOnly}> · {row.classLabel}</span>
                      </TableCell>
                      <TableCell className={styles.records}>{row.records}</TableCell>
                      <TableCell className={styles.verbCell}>{verbs[row.requestId]}</TableCell>
                    </TableRow>
                  );
                })}
              </React.Fragment>
            );
          })}
        </TableBody>
      </Table>
    </ActivityCommandContext.Provider>
  );
}
