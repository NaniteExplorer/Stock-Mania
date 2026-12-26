import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { todayInIST } from "@/core/time/today";
import { count, percentage, rupee } from "@/core/format";
import type { CalendarDate } from "@/core/time";
import type { Instalment, InstalmentStatus, ScheduleState, StepUp } from "@/domain/contribution-schedule";
import type { ScheduleView } from "@/app/investment-plans.usecases";
import { Page as Shell, Masthead, KpiStrip, Kpi } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import { FormModal } from "@/components/ui/form-modal";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Dropdown } from "@/components/ui/dropdown";
import { Checkbox } from "@/components/ui/checkbox";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { actOnScheduleAction, confirmInstalmentAction, createScheduleAction } from "./actions";
import { ActionForm } from "./action-form";
import { scheduleTargetAccounts, sipFundOptions } from "./schedule-targets";
import styles from "@/components/ui/schedule-board.module.css";

export const metadata: Metadata = { title: "Schedules" };

/** Mark glyph plus a text label: status is never carried by colour alone. */
const MARK: Record<InstalmentStatus, { glyph: string; label: string }> = {
  PAID: { glyph: "✓", label: "paid" },
  LATE: { glyph: "!", label: "late" },
  MISSED: { glyph: "×", label: "missed" },
  SKIPPED: { glyph: "–", label: "skipped" },
  DUE: { glyph: "·", label: "due" },
  UPCOMING: { glyph: "", label: "upcoming" },
};
const STATE_TONE: Record<ScheduleState, StatusTone> = { ACTIVE: "gain", PAUSED: "warning", STOPPED: "neutral", ENDED: "neutral" };
const CADENCE: Record<string, string> = { MONTHLY: "Monthly", QUARTERLY: "Quarterly", HALF_YEARLY: "Half-yearly", ANNUAL: "Yearly" };

const day = (d: CalendarDate) =>
  new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d.toUtcInstant());

function stepLabel(step: StepUp | null): string {
  if (!step) return "";
  return step.kind === "PERCENT" ? `+${percentage(step.percent, 0)} / yr` : `+${rupee(step.amount, 0)} / yr`;
}

/**
 * Schedules — SIPs, RDs and NPS / PPF / EPF autopay in one list (approved mockup
 * Schedules.dc.html). Read: `plans.schedules`; writes go through server actions in
 * `./actions.ts`. The manage panel is a URL (`?manage=<id>`), so it survives reload.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ manage?: string | string[] }> }) {
  await connection();
  const userId = await currentUserId();
  await ensureSeeded(userId);
  const today = todayInIST();

  const { plans, repositories } = services();
  const [result, accounts, instruments] = await Promise.all([
    plans.schedules.execute({ userId, asOf: today }),
    repositories.accounts.list(userId, { includeClosed: false }),
    repositories.instruments.list(userId, { includeClosed: true }),
  ]);
  if (!result.ok) throw new Error(result.error.message);
  const view = result.value;
  // F36: instrument holding accounts are not schedule targets (cash with no units).
  const assetAccounts = scheduleTargetAccounts(
    accounts.map((a) => ({ id: a.id.value, name: a.name, isSystem: a.isSystem, typeName: a.type.name })),
    new Set(instruments.map((i) => i.assetAccountId.value)),
  );
  // P10-4: a SIP can be bound to a fund; each confirm then records a buy of units.
  const funds = sipFundOptions(instruments.filter((i) => !i.isClosed).map((i) => ({ id: i.id.value, name: i.name, kind: i.kind })));

  const manageParam = (await searchParams).manage;
  const manageId = Array.isArray(manageParam) ? manageParam[0] : manageParam;
  const managed = view.schedules.find((s) => s.schedule.id === manageId) ?? null;

  if (view.schedules.length === 0) {
    return (
      <Shell>
        <Masthead title="Schedules" side={<NewScheduleForm accounts={assetAccounts} funds={funds} today={today} />} />
        <Banner title="No schedules yet">
          <p>Add a SIP, RD or NPS / PPF / EPF autopay once and each instalment posts itself on its due date.</p>
        </Banner>
      </Shell>
    );
  }

  const states = (s: ScheduleState) => view.schedules.filter((v) => v.state === s).length;
  const active = states("ACTIVE");

  return (
    <Shell>
      <Masthead
        title="Schedules"
        subtitle={`Every month, on autopilot · ${count(active)} active · ${count(states("PAUSED"))} paused · ${count(states("STOPPED"))} stopped`}
        hero={rupee(view.monthlyCommitted, 0)}
        side={<NewScheduleForm accounts={assetAccounts} funds={funds} today={today} />}
      />

      <KpiStrip>
        <Kpi label="Committed / month" value={rupee(view.monthlyCommitted, 0)} detail="Active schedules, quarterly and yearly spread per month" />
        <Kpi label="Schedules" value={count(view.schedules.length)} detail={`${count(active)} active`} />
        <Kpi label="Due in 30 days" value={count(view.dueNext30.length)} detail={view.dueNext30[0] ? `Next ${day(view.dueNext30[0].instalment.dueOn)}` : "Nothing due"} />
      </KpiStrip>

      <section aria-labelledby="due-next">
        <h2 id="due-next" className={styles.eyebrow}>Due in next 30 days</h2>
        {view.dueNext30.length === 0 ? (
          <p className={styles.meta}>Nothing falls due in the next 30 days.</p>
        ) : (
          <ul className={styles.strip}>
            {view.dueNext30.map((d) => (
              <li key={`${d.label}-${d.instalment.dueOn.toISO()}`} className={styles.stripItem}>
                <span className={styles.name}>{d.label}</span>
                <span>{rupee(d.instalment.expected, 0)} · {day(d.instalment.dueOn)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className={styles.layout}>
        <div className={styles.list} role="table" aria-label="Schedules">
          <div className={`${styles.row} ${styles.head}`} role="row">
            <span role="columnheader">Schedule</span>
            <span role="columnheader" className={styles.num}>Amount</span>
            <span role="columnheader" className={styles.num}>Next</span>
            <span role="columnheader">Last 6</span>
            <span role="columnheader" className={styles.num}>Status</span>
          </div>
          {view.schedules.map((v) => <ScheduleRow key={v.schedule.id} view={v} open={v.schedule.id === managed?.schedule.id} />)}
          <p className={styles.note}>Squares: ✓ paid on time · ! late · × missed · – skipped. Open Manage on a row to change it.</p>
          <p className={styles.note}>
            <strong>Nothing to type each month.</strong> Each instalment posts on its due date and is confirmed with one tap — or automatically, with auto-confirm on. You only step in to change, skip or stop.
          </p>
        </div>

        {managed && <ManagePanel view={managed} today={today} />}
      </div>

    </Shell>
  );
}

function ScheduleRow({ view, open }: { view: ScheduleView; open: boolean }) {
  const { schedule, state, next, recent } = view;
  const t = schedule.terms;
  const late = view.needsAttention.length > 0;
  const history = recent.map((i) => MARK[i.status].label).join(", ") || "none yet";
  return (
    <div className={late ? `${styles.row} ${styles.attention}` : styles.row} role="row">
      <div role="cell">
        <div className={styles.name}>{schedule.label}</div>
        <div className={styles.meta}>
          {t.target} · {CADENCE[t.cadence]} · from {day(t.startsOn)}
          {" · "}
          <Link href={open ? "/investments/schedules" : `/investments/schedules?manage=${encodeURIComponent(schedule.id)}`} aria-expanded={open}>
            {open ? "Close" : "Manage"}<span className={styles.srOnly}> {schedule.label}</span>
          </Link>
        </div>
      </div>
      <div role="cell" className={styles.num}>
        <div className={styles.name}>{rupee(view.currentAmount, 0)}</div>
        <div className={styles.meta}>{stepLabel(t.stepUp)}</div>
      </div>
      <div role="cell" className={styles.num}>{late ? "Overdue" : next ? day(next.dueOn) : "—"}</div>
      <div role="cell">
        <div className={styles.center} aria-label={`Last six: ${history}`}>
          {recent.map((i) => (
            <span key={i.dueOn.toISO()} className={styles.mark} data-status={i.status} title={`${day(i.dueOn)}: ${MARK[i.status].label}`}>
              <span aria-hidden="true">{MARK[i.status].glyph}</span>
              <span className={styles.srOnly}>{day(i.dueOn)} {MARK[i.status].label}</span>
            </span>
          ))}
        </div>
      </div>
      <div role="cell" className={styles.num}>
        <StatusBadge tone={late ? "loss" : STATE_TONE[state]}>{late ? "Missed" : state.charAt(0) + state.slice(1).toLowerCase()}</StatusBadge>
      </div>
    </div>
  );
}

function Hidden({ intent, id }: { intent: string; id: string }) {
  return <><input type="hidden" name="intent" value={intent} /><input type="hidden" name="scheduleId" value={id} /></>;
}

function ManagePanel({ view, today }: { view: ScheduleView; today: CalendarDate }) {
  const id = view.schedule.id;
  const target: Instalment | null = view.needsAttention[0] ?? view.next;
  const dueOn = target?.dueOn.toISO() ?? today.toISO();
  const amount = (target?.expected ?? view.currentAmount).toDecimalString();
  const stopped = view.state === "STOPPED" || view.state === "PAUSED";
  const fundBound = view.schedule.instrumentId !== null;
  return (
    <aside className={styles.side} aria-label={`Manage ${view.schedule.label}`}>
      <div className={styles.eyebrow}>Manage · {view.schedule.label}</div>
      <p className={styles.meta}>
        Paid {rupee(view.paid, 0)} of {rupee(view.expectedToDate, 0)} expected to date. Each instalment posts on its due date and is confirmed with one tap{view.schedule.autoConfirm ? " (auto-confirm is on)" : ""}.
      </p>

      <h3 className={styles.eyebrow}>This instalment · {target ? day(target.dueOn) : "none"}</h3>
      {target && (
        <>
          <ActionForm action={confirmInstalmentAction} submit={fundBound ? "Record units" : "Post it now"} variant="default">
            <Hidden intent="PAID" id={id} />
            <input type="hidden" name="dueOn" value={dueOn} />
            {fundBound && (
              <>
                <Field name="nav" id="confirm-nav" label="NAV (₹ per unit)" hint="From the fund statement for this instalment" required>
                  {(p) => <Input {...p} name="nav" className="tnum" inputMode="decimal" placeholder="85.4210" required />}
                </Field>
                <Field name="units" id="confirm-units" label="Units allotted" required>
                  {(p) => <Input {...p} name="units" className="tnum" inputMode="decimal" placeholder="58.532" required />}
                </Field>
              </>
            )}
            <p className={styles.meta}>
              {!view.schedule.fundingAccountId
                ? "Set a paid-from account on this schedule to post it; until then, mark it paid below."
                : fundBound
                  ? `Records a buy of these units for exactly ${rupee(target.expected, 2)} from the paid-from account and marks it paid.`
                  : "Moves the money from the paid-from account into this one and marks it paid."}
            </p>
          </ActionForm>
          <ActionForm action={actOnScheduleAction} submit="Change this one">
            <Hidden intent="OVERRIDE" id={id} />
            <input type="hidden" name="dueOn" value={dueOn} />
            <Field name="amount" id="override-amount" label="Amount for this instalment only" required>
              {(p) => <Input {...p} name="amount" inputMode="decimal" defaultValue={amount} required />}
            </Field>
          </ActionForm>
          <ActionForm action={actOnScheduleAction} submit="Skip this one">
            <Hidden intent="SKIP" id={id} />
            <input type="hidden" name="dueOn" value={dueOn} />
          </ActionForm>
          <ActionForm action={actOnScheduleAction} submit="Mark paid">
            <Hidden intent="PAID" id={id} />
            <input type="hidden" name="dueOn" value={dueOn} />
            <Field name="paidOn" id="paid-on" label="Paid on" required>
              {(p) => <Input {...p} type="date" name="paidOn" defaultValue={today.toISO()} required />}
            </Field>
            <Field name="amount" id="paid-amount" label="Amount paid" required>
              {(p) => <Input {...p} name="amount" inputMode="decimal" defaultValue={amount} required />}
            </Field>
          </ActionForm>
        </>
      )}

      <h3 className={styles.eyebrow}>From now on</h3>
      <ActionForm action={actOnScheduleAction} submit="Change amount">
        <Hidden intent="CHANGE_AMOUNT" id={id} />
        <Field name="from" id="change-from" label="From" required>
          {(p) => <Input {...p} type="date" name="from" defaultValue={dueOn} required />}
        </Field>
        <Field name="amount" id="change-amount" label="New amount" hint="Step-up restarts from this date" required>
          {(p) => <Input {...p} name="amount" inputMode="decimal" defaultValue={view.currentAmount.toDecimalString()} required />}
        </Field>
      </ActionForm>
      <ActionForm action={actOnScheduleAction} submit="Pause">
        <Hidden intent="PAUSE" id={id} />
        <input type="hidden" name="from" value={dueOn} />
        <Field name="months" id="pause-months" label="Pause for" required>
          {(p) => (
            <Dropdown {...p} name="months" defaultValue="1" required
              options={[1, 2, 3, 4, 5, 6].map((n) => ({ value: String(n), label: n === 1 ? "1 month" : `${n} months` }))} />
          )}
        </Field>
      </ActionForm>
      {stopped ? (
        <ActionForm action={actOnScheduleAction} submit="Resume today" variant="default">
          <Hidden intent="RESUME" id={id} />
        </ActionForm>
      ) : (
        <ActionForm action={actOnScheduleAction} submit="Stop schedule…" variant="destructive">
          <Hidden intent="STOP" id={id} />
          <p className={styles.meta}>Stopping keeps every past entry. You can resume later.</p>
        </ActionForm>
      )}
      <Button asChild variant="ghost" size="sm"><Link href="/investments/schedules">Close</Link></Button>
    </aside>
  );
}

function NewScheduleForm({ accounts, funds, today }: { accounts: readonly { id: string; name: string }[]; funds: readonly { id: string; name: string }[]; today: CalendarDate }) {
  return (
    <FormModal label="Add schedule" add variant="default" id="add-schedule" title="New schedule" description="A SIP, RD or retirement autopay. It posts on each due date.">
      {accounts.length === 0 ? (
        <p className={styles.meta}>Open an asset account first — a schedule pays into one. <Link href="/accounts">Go to accounts</Link></p>
      ) : (
        <ActionForm action={createScheduleAction} submit="Add schedule" variant="default">
          <div className={styles.grid}>
            <Field name="label" id="new-label" label="Name" required>
              {(p) => <Input {...p} name="label" placeholder="Parag Parikh Flexi Cap" required />}
            </Field>
            <Field name="target" id="new-target" label="Type" required>
              {(p) => (
                <Dropdown {...p} name="target" defaultValue="SIP" required
                  options={["SIP", "RD", "NPS", "PPF", "EPF"].map((v) => ({ value: v, label: v }))} />
              )}
            </Field>
            <Field name="accountId" id="new-account" label="Pays into" hint={funds.length > 0 ? "Leave empty when a fund is chosen below" : undefined} required={funds.length === 0}>
              {(p) => (
                <Dropdown {...p} name="accountId" required={funds.length === 0} placeholder="Choose an account" searchable
                  options={accounts.map((a) => ({ value: a.id, label: a.name }))} />
              )}
            </Field>
            {funds.length > 0 && (
              <Field name="instrumentId" id="new-fund" label="Fund (SIP only)" hint="Each instalment then records units bought at the statement NAV">
                {(p) => (
                  <Dropdown {...p} name="instrumentId" placeholder="No fund: cash only" searchable
                    options={funds.map((f) => ({ value: f.id, label: f.name }))} />
                )}
              </Field>
            )}
            <Field name="fundingAccountId" id="new-funding" label="Paid from" hint="Needed to post each instalment into your ledger">
              {(p) => (
                <Dropdown {...p} name="fundingAccountId" placeholder="Choose the bank account" searchable
                  options={accounts.map((a) => ({ value: a.id, label: a.name }))} />
              )}
            </Field>
            <Field name="amount" id="new-amount" label="Amount (₹)" required>
              {(p) => <Input {...p} name="amount" inputMode="decimal" placeholder="5000" required />}
            </Field>
            <Field name="cadence" id="new-cadence" label="Every" required>
              {(p) => (
                <Dropdown {...p} name="cadence" defaultValue="MONTHLY" required
                  options={Object.entries(CADENCE).map(([v, l]) => ({ value: v, label: l }))} />
              )}
            </Field>
            <Field name="startsOn" id="new-starts" label="First due date" required>
              {(p) => <Input {...p} type="date" name="startsOn" defaultValue={today.toISO()} required />}
            </Field>
            <Field name="stepUpPercent" id="new-step" label="Yearly step-up %" hint="Optional">
              {(p) => <Input {...p} name="stepUpPercent" inputMode="decimal" placeholder="10" />}
            </Field>
            <Field name="endsOn" id="new-ends" label="Ends on" hint="Optional">
              {(p) => <Input {...p} type="date" name="endsOn" />}
            </Field>
            <Field name="graceDays" id="new-grace" label="Grace days" hint="Days before an unpaid instalment counts as missed">
              {(p) => <Input {...p} type="number" name="graceDays" min={0} max={31} defaultValue="3" />}
            </Field>
          </div>
          <Checkbox name="autoConfirm" label="Auto-confirm each instalment (cash schedules only)" />
        </ActionForm>
      )}
    </FormModal>
  );
}
