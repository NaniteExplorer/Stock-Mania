import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import Link from "next/link";
import { Currency, Money } from "@/core/money";
import { formatMoney } from "@/ui/format";
import styles from "@/ui/accounts/analytics.module.css";
import { RANGES, type AccountsAnalyticsView, type RangeKey } from "@/app/account-analytics.usecases";
import { BalanceOverTime, CashFlowChart } from "./analytics-charts";
import { TrackCommitment } from "./track-commitment";
import { draftFrom, isTracked, type TrackedCommitment } from "./recurring-commitment";

/**
 * Accounts analytics sections (plan: _architecture/requirements/accounts-analytics.md;
 * layout: the approved mockup). Server-rendered; only the two charts hydrate.
 * Bars are SVG `<rect width>` attributes, never inline style.
 */

const INR = Currency.of("INR");
const m0 = (minor: string) => formatMoney(Money.fromMinor(BigInt(minor), INR), 0);
const pct = (v: number | null, digits = 0) => (v === null ? "—" : `${(v * 100).toFixed(digits)}%`);
const isNeg = (minor: string) => minor.startsWith("-");
const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const monthName = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });

const HUE = [styles.hue0, styles.hue1, styles.hue2, styles.hue3, styles.hue4];

/** Square 4px share bar. `hue` = the account's balance-chart colour (list index; 6th+ muted). */
function Bar({ share, tone = "accent", hue }: { share: number; tone?: "accent" | "muted"; hue?: number }) {
  const width = Math.max(0, Math.min(100, share * 100));
  return (
    <svg className={styles.bar} viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden>
      <rect x="0" y="0" width="100" height="4" className={styles.barTrack} shapeRendering="crispEdges" />
      <rect x="0" y="0" width={width.toFixed(2)} height="4" className={hue !== undefined ? (hue < HUE.length ? HUE[hue] : styles.barMuted) : tone === "accent" ? styles.barFill : styles.barMuted} shapeRendering="crispEdges" />
    </svg>
  );
}

function RangeNav({ range, query }: { range: RangeKey; query: Record<string, string | undefined> }) {
  return (
    <nav className={styles.seg} aria-label="Range">
      {RANGES.map((r) => {
        const params = new URLSearchParams(Object.entries(query).filter((e): e is [string, string] => Boolean(e[1])));
        params.set("range", r);
        return (
          <Link key={r} href={`/accounts?${params.toString()}`} aria-current={r === range ? "true" : undefined} scroll={false} className={styles.segItem}>
            {r}
          </Link>
        );
      })}
    </nav>
  );
}

function Card({ id, eyebrow, title, children, wide }: { id: string; eyebrow: string; title: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <section className={`${styles.card} ${wide ? styles.wide : ""}`} aria-labelledby={id}>
      <p className={styles.eyebrow}>{eyebrow}</p>
      <h2 id={id} className={styles.cardTitle}>{title}</h2>
      {children}
    </section>
  );
}

function Tile({ eyebrow, value, sub, tone }: { eyebrow: string; value: React.ReactNode; sub?: React.ReactNode; tone?: "up" | "down" | "warn" }) {
  return (
    <div className={styles.tile}>
      <p className={styles.eyebrow}>{eyebrow}</p>
      <p className={`${styles.tileValue} ${styles.num} ${tone ? styles[tone] : ""}`}>{value}</p>
      {sub && <p className={styles.tileSub}>{sub}</p>}
    </div>
  );
}

/** Offers a detected payment as a commitment. `commitments` is null when they could not be read, so nothing is offered twice. */
function RecurringCommitment({ recurring, commitments }: { recurring: AccountsAnalyticsView["recurring"][number]; commitments: readonly TrackedCommitment[] | null }) {
  const draft = draftFrom(recurring);
  if (!draft || commitments === null) return null;
  if (isTracked(recurring, draft, commitments)) return <Link href="/commitments" className={styles.tracked}>In commitments</Link>;
  return <span className={styles.trackAction}>
    <TrackCommitment label={recurring.label} draft={draft} />
  </span>;
}

export function AccountsAnalytics({ view, query, commitments = null }: { view: AccountsAnalyticsView; query: Record<string, string | undefined>; commitments?: readonly TrackedCommitment[] | null }) {
  if (view.accounts.length === 0) {
    return (
      <section className={styles.emptyCard} aria-labelledby="an-empty">
        <p className={styles.eyebrow}>No history yet</p>
        <h2 id="an-empty" className={styles.cardTitle}>Import a bank statement to see trends</h2>
        <p className={styles.note}>Analytics cover bank, savings and cash accounts in rupees.</p>
      </section>
    );
  }
  const netDelta = BigInt(view.thisMonth.net) - BigInt(view.thisMonth.lastMonthNet);
  const shortHistory = view.historyDays < 60;

  return (
    <div className={styles.root}>
      {shortHistory && (
        <p className={styles.note} role="note">
          Only {view.historyDays} day{view.historyDays === 1 ? "" : "s"} of history so far — trends and scores firm up after two months.
        </p>
      )}

      <Card id="an-bot" eyebrow="Trend" title="Balance over time" wide>
        <BalanceOverTime
          accounts={view.accounts.map((a) => ({ id: a.id, name: a.name }))}
          points={view.series}
          rangeNav={<RangeNav range={view.range} query={query} />}
        />
        <p className={styles.note}>
          Net this month <span className={`${styles.num} ${isNeg(view.thisMonth.net) ? styles.down : styles.up}`}>{m0(view.thisMonth.net)}</span>
          {" · "}
          {netDelta >= 0n ? "up" : "down"} <span className={styles.num}>{m0((netDelta < 0n ? -netDelta : netDelta).toString())}</span> on last month
          {view.granularity !== "day" && ` · one point per ${view.granularity}`}
        </p>
      </Card>

      <div className={styles.grid2}>
        <Card id="an-cf" eyebrow="Last 12 months" title="Cash flow">
          <CashFlowChart months={view.cashFlow} />
        </Card>
        <Card id="an-share" eyebrow="Today" title="Account share">
          <ul className={styles.list}>
            {view.accounts.map((a, i) => (
              <li key={a.id} className={styles.shareRow}>
                <span className={styles.rowName}>{a.name}</span>
                <span className={`${styles.num} ${styles.rowValue}`}>{m0(a.balance)}</span>
                <span className={`${styles.num} ${styles.rowPct}`}>{pct(a.share)}</span>
                <Bar share={a.share} hue={view.accounts.length > HUE.length && i >= HUE.length - 1 ? HUE.length - 1 : i} />
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className={styles.grid2}>
        <Card id="an-cat" eyebrow="This month · by keyword" title="Where the money went">
          {view.categories.length === 0 ? (
            <p className={styles.note}>No spending recorded this month.</p>
          ) : (
            <ul className={styles.list}>
              {view.categories.map((c) => (
                <li key={c.code} className={styles.shareRow}>
                  <span className={styles.rowName}>{c.name}</span>
                  <span className={`${styles.num} ${styles.rowValue}`}>{m0(c.amount)}</span>
                  <span className={`${styles.num} ${styles.rowPct}`}>{pct(c.share)}</span>
                  <Bar share={c.share} tone={c.code === "__other" ? "muted" : "accent"} />
                </li>
              ))}
            </ul>
          )}
          <p className={styles.note}><Link href="/transactions" className={styles.link}>Review categories</Link></p>
        </Card>
        <Card id="an-mv" eyebrow="This month" title="Largest movements">
          {view.largest.in.length + view.largest.out.length === 0 ? (
            <p className={styles.note}>Nothing has come in or gone out this month.</p>
          ) : (
            <div className={styles.moves}>
              {(["in", "out"] as const).map((side) => (
                <div key={side}>
                  <h3 className={styles.subhead}>{side === "in" ? "Money in" : "Money out"}</h3>
                  <ul className={styles.list}>
                    {view.largest[side].map((mv, i) => (
                      <li key={`${mv.date}-${i}`} className={`${styles.moveRow} ${side === "in" ? styles.moveIn : styles.moveOut}`}>
                        <span className={styles.rowName} title={mv.description}>{mv.description}</span>
                        <span className={`${styles.num} ${side === "in" ? styles.up : styles.down}`}>{m0(mv.amount)}</span>
                        <span className={styles.rowMeta}>{longDate(mv.date)} · {mv.account}</span>
                      </li>
                    ))}
                    {view.largest[side].length === 0 && <li className={styles.note}>None</li>}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <section className={styles.tiles} aria-label="Insights">
        <Tile eyebrow="Idle cash" value={m0(view.insights.idleCash)} sub="Above 6 months of average spending" />
        <Tile eyebrow="Avg daily balance" value={m0(view.insights.avgDailyBalance)} sub="Last 90 days, all accounts" />
        <Tile eyebrow="Interest earned · 12M" value={m0(view.insights.interest12m)} sub="Income:Investing:Interest" tone="up" />
        <Tile eyebrow="Savings rate · 12M" value={pct(view.insights.savingsRate12m)} sub="Net ÷ money in" />
        <Tile
          eyebrow="Cash runway"
          value={view.runwayMonths === null ? "—" : `${view.runwayMonths.toFixed(1)} mo`}
          sub="Balance ÷ avg monthly out (last 6 complete months)"
          tone={view.runwayMonths !== null && view.runwayMonths < 3 ? "warn" : undefined}
        />
        <Tile
          eyebrow={`Spending pace · day ${view.pace.day}`}
          value={m0(view.pace.monthToDate)}
          sub={
            <>
              {view.pace.change === null ? "Nothing spent by this day last month" : `${view.pace.change >= 0 ? "+" : ""}${pct(view.pace.change)} vs same day last month`}
              {" · on pace for "}<span className={styles.num}>{m0(view.pace.projected)}</span>
            </>
          }
          tone={view.pace.change !== null && view.pace.change > 0.1 ? "warn" : undefined}
        />
        <Tile
          eyebrow="Bank charges & bounces · 12M"
          value={m0((BigInt(view.charges.charges.total) + BigInt(view.charges.bounces.total)).toString())}
          sub={`${view.charges.charges.count} charge${view.charges.charges.count === 1 ? "" : "s"} · ${view.charges.bounces.count} bounce${view.charges.bounces.count === 1 ? "" : "s"}`}
          tone={view.charges.bounces.count > 0 ? "down" : undefined}
        />
        <Tile
          eyebrow="Salary"
          value={view.salary ? `Day ${view.salary.dayOfMonth}` : "Not detected"}
          sub={
            view.salary
              ? `${m0(view.salary.typical)} typical · spent ${pct(view.salary.spent7)} in 7 days, ${pct(view.salary.spent15)} in 15`
              : "Needs a regular credit in two or more months"
          }
        />
      </section>

      <div className={styles.grid2}>
        <Card id="an-health" eyebrow="Weights shown" title="Money health">
          <p className={`${styles.score} ${styles.num}`}>
            {view.health.score === null ? "—" : view.health.score}
            <span className={styles.scoreMax}>/100</span>
          </p>
          <div className={styles.tableScroll} role="region" tabIndex={0} aria-label="Health score parts">
          <Table className={styles.table}>
            <TableCaption className={styles.srOnly}>Health score parts</TableCaption>
            <TableHeader><TableRow><TableHead>Part</TableHead><TableHead>Weight</TableHead><TableHead>Score</TableHead></TableRow></TableHeader>
            <TableBody>
              {view.health.parts.map((p) => (
                <TableRow key={p.part}>
                  <TableHead scope="row">{p.label}</TableHead>
                  <TableCell className={styles.num}>{p.weight}</TableCell>
                  <TableCell className={styles.num}>{p.score === null ? "n/a" : p.score}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
          <p className={styles.note}>
            Parts marked n/a have no data; their weight is spread over the rest.
            {view.stability &&
              ` Stability ${view.stability.score}: ${view.stabilityWeights.inflow} × steady income (CV ${view.stability.cvIn.toFixed(2)}) + ${view.stabilityWeights.outflow} × steady spending (CV ${view.stability.cvOut.toFixed(2)}) + ${view.stabilityWeights.positiveMonths} × ${view.stability.positiveMonths}/${view.stability.months} months net positive.`}
          </p>
        </Card>

        <Card id="an-mab" eyebrow="This month" title="Minimum balance">
          {view.mab.length === 0 ? (
            <p className={styles.note}>No bank accounts.</p>
          ) : (
            <ul className={styles.list}>
              {view.mab.map((a) => (
                <li key={a.accountId} className={styles.moveRow}>
                  <span className={styles.rowName}>{a.name}</span>
                  <span className={`${styles.num} ${a.shortfall !== "0" ? styles.down : ""}`}>
                    {a.minBalance === null ? m0(a.projected) : a.shortfall === "0" ? "On track" : `Short ${m0(a.shortfall)}`}
                  </span>
                  <span className={styles.rowMeta}>
                    Average so far {m0(a.mabSoFar)} · projected {m0(a.projected)}
                    {a.minBalance === null ? " · no minimum set" : ` · needs ${m0(a.minBalance)}`}
                    {a.topUpPerDay && ` · keep ${m0(a.topUpPerDay)} more for the remaining days`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className={styles.note}>Set a minimum on the account&apos;s page.</p>
        </Card>
      </div>

      <div className={styles.grid2}>
        <Card id="an-rec" eyebrow="Detected from repeats" title="Recurring payments">
          {view.recurring.length === 0 ? (
            <p className={styles.note}>None found — needs three or more similar debits at a regular gap.</p>
          ) : (
            <ul className={styles.list}>
              {view.recurring.map((r) => (
                <li key={r.label} className={styles.moveRow}>
                  <span className={styles.rowName} title={r.label}>{r.label}</span>
                  <span className={styles.num}>{m0(r.typical)}</span>
                  <span className={styles.rowMeta}>
                    every ~{r.cadenceDays} days · {r.hits} times · {m0(r.annualCost)}/yr · next ~{longDate(r.nextExpected)}
                  </span>
                  <RecurringCommitment recurring={r} commitments={commitments} />
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card id="an-low" eyebrow="Last 90 days" title="Low-balance days">
          <ul className={styles.list}>
            {view.lowBalance.accounts.map((a) => (
              <li key={a.name} className={styles.moveRow}>
                <span className={styles.rowName}>{a.name}</span>
                <span className={`${styles.num} ${a.days > 0 ? styles.down : ""}`}>{a.days} day{a.days === 1 ? "" : "s"}</span>
                <span className={styles.rowMeta}>below {a.threshold === null ? "zero" : m0(a.threshold)}</span>
              </li>
            ))}
          </ul>
          <h3 className={styles.subhead}>Lowest combined balance each month</h3>
          <ul className={styles.lows}>
            {view.lowBalance.lowestPerMonth.slice(-6).map((l) => (
              <li key={l.month}>
                <span className={styles.rowMeta}>{monthName(l.month)}</span>
                <span className={`${styles.num} ${isNeg(l.balance) ? styles.down : ""}`}>{m0(l.balance)}</span>
                <span className={styles.rowMeta}>{longDate(l.date)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Card id="an-cash" eyebrow="Last 6 months" title="Cash withdrawals" wide>
        <div className={styles.tableScroll} role="region" tabIndex={0} aria-label="Cash withdrawals">
        <Table className={styles.table}>
          <TableCaption className={styles.srOnly}>ATM withdrawals against spending recorded on cash accounts</TableCaption>
          <TableHeader>
            <TableRow><TableHead>Month</TableHead><TableHead>Withdrawn</TableHead><TableHead>Times</TableHead><TableHead>Cash spending recorded</TableHead><TableHead>Not accounted for</TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {view.cash.map((c) => (
              <TableRow key={c.month}>
                <TableHead scope="row">{monthName(c.month)}</TableHead>
                <TableCell className={styles.num}>{m0(c.withdrawn)}</TableCell>
                <TableCell className={styles.num}>{c.withdrawals}</TableCell>
                <TableCell className={styles.num}>{m0(c.cashSpent)}</TableCell>
                <TableCell className={`${styles.num} ${c.untracked !== "0" ? styles.warn : ""}`}>{m0(c.untracked)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        </div>
        <p className={styles.note}>
          Withdrawals are bank debits matching: {view.keywords.atm.join(", ")}. Charges match: {view.keywords.charges.slice(0, 6).join(", ")}…
        </p>
      </Card>
    </div>
  );
}

