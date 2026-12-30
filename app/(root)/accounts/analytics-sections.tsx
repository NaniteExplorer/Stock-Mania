import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import Link from "next/link";
import { Currency, Money } from "@/core/money";
import { formatMoney } from "@/ui/format";
import styles from "@/ui/accounts/analytics.module.css";
import v3 from "@/ui/accounts/accounts-v3.module.css";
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

/** Offers a detected payment as a commitment. `commitments` is null when they could not be read, so nothing is offered twice. */
function RecurringCommitment({ recurring, commitments }: { recurring: AccountsAnalyticsView["recurring"][number]; commitments: readonly TrackedCommitment[] | null }) {
  const draft = draftFrom(recurring);
  if (!draft || commitments === null) return null;
  if (isTracked(recurring, draft, commitments)) return <Link href="/commitments" className={styles.tracked}>In commitments</Link>;
  return <span className={styles.trackAction}>
    <TrackCommitment label={recurring.label} draft={draft} />
  </span>;
}

function Cluster({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return (
    <div className={v3.cluster}>
      <div className={v3.clusterHead}>
        <h3 className={v3.clusterTitle}>{title}</h3>
        <span className={v3.clusterSub}>{sub}</span>
      </div>
      <div className={v3.clusterItems}>{children}</div>
    </div>
  );
}

function Lens({ eyebrow, value, sub, tone, meter, tag }: { eyebrow: string; value: React.ReactNode; sub?: React.ReactNode; tone?: "up" | "down" | "warn"; meter?: number | null; tag?: string }) {
  return (
    <div className={v3.lens}>
      <p className={styles.eyebrow}>{eyebrow}</p>
      <p className={`${v3.lensValue} ${styles.num} ${tone ? styles[tone] : ""}`}>{value}</p>
      {meter !== undefined && meter !== null && <Bar share={meter} />}
      {tag && <span className={v3.tagClean}>{tag}</span>}
      {sub && <p className={styles.tileSub}>{sub}</p>}
    </div>
  );
}

/** In / Out / Kept over the cash-flow window, as computed by the use case. */
function CashFlowTotals({ totals }: { totals: AccountsAnalyticsView["cashFlowTotals"] }) {
  const kept = totals.keptShare;
  return (
    <div className={v3.cfTotals}>
      <div><p className={styles.eyebrow}>In</p><p className={`${v3.cfValue} ${styles.num}`}>{m0(totals.in)}</p></div>
      <div><p className={styles.eyebrow}>Out</p><p className={`${v3.cfValue} ${styles.num}`}>{m0(totals.out)}</p></div>
      <div><p className={styles.eyebrow}>Kept</p><p className={`${v3.cfValue} ${styles.num} ${kept !== null && kept < 0 ? styles.down : styles.up}`}>{pct(kept)}</p></div>
    </div>
  );
}

/** Segments sized by weight, filled by score; the centre shows the score. */
function HealthRing({ score, parts }: { score: number | null; parts: AccountsAnalyticsView["health"]["parts"] }) {
  const r = 44;
  const c = 2 * Math.PI * r;
  const totalWeight = parts.reduce((a, p) => a + p.weight, 0) || 1;
  const gap = 2;
  const lengths = parts.map((p) => (p.weight / totalWeight) * c);
  const arcs = parts.map((p, i) => {
    const start = lengths.slice(0, i).reduce((a, l) => a + l, 0);
    const length = Math.max(0, lengths[i] - gap);
    return { key: p.part, start, length, fill: p.score === null ? 0 : (length * p.score) / 100, na: p.score === null };
  });
  return (
    <svg className={v3.ring} viewBox="0 0 120 120" role="img" aria-label={`Money health ${score ?? "not available"} of 100`}>
      <g transform="rotate(-90 60 60)">
        {arcs.map((a) => (
          <g key={a.key}>
            <circle cx="60" cy="60" r={r} className={a.na ? v3.ringNa : v3.ringTrack} strokeDasharray={`${a.length} ${c}`} strokeDashoffset={-a.start} />
            {a.fill > 0 && <circle cx="60" cy="60" r={r} className={v3.ringFill} strokeDasharray={`${a.fill} ${c}`} strokeDashoffset={-a.start} />}
          </g>
        ))}
      </g>
      <text x="60" y="64" textAnchor="middle" className={v3.ringScore}>{score ?? "—"}</text>
      <text x="60" y="80" textAnchor="middle" className={v3.ringMax}>of 100</text>
    </svg>
  );
}

/** One account's month: average so far, projected month-end average, and the needed minimum. */
function MinimumStrip({ entry }: { entry: AccountsAnalyticsView["mab"][number] }) {
  const values = [entry.mabSoFar, entry.projected, entry.minBalance ?? "0"].map((v) => Number(v));
  const max = Math.max(...values, 1) * 1.15;
  const at = (minor: string) => Math.max(0, Math.min(100, (Number(minor) / max) * 100));
  const short = entry.shortfall !== "0";
  return (
    <li className={v3.mabItem}>
      <div className={v3.mabHead}>
        <span className={v3.mabName}>{entry.name}</span>
        <span className={`${styles.num} ${v3.mabValue} ${short ? styles.down : ""}`}>
          {entry.minBalance === null ? m0(entry.projected) : short ? `Short ${m0(entry.shortfall)}` : m0(entry.projected)}
          <span className={v3.mabUnit}>{entry.minBalance === null || short ? "" : " projected"}</span>
        </span>
      </div>
      <svg className={v3.mabBar} viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden>
        <rect x="0" y="4" width="100" height="2" className={v3.mabTrack} />
        <rect x="0" y="4" width={at(entry.mabSoFar).toFixed(1)} height="2" className={short ? v3.mabFillShort : v3.mabFill} />
        {entry.minBalance !== null && <rect x={(at(entry.minBalance) - 0.3).toFixed(1)} y="0" width="0.6" height="10" className={v3.mabNeed} />}
        <rect x={(at(entry.projected) - 1).toFixed(1)} y="3" width="2" height="4" className={v3.mabProj} />
      </svg>
      <div className={v3.mabMeta}>
        <span>Average so far {m0(entry.mabSoFar)}</span>
        <span>{entry.minBalance === null ? "No minimum set" : `Needs ${m0(entry.minBalance)}`}</span>
      </div>
      {entry.topUpPerDay && <p className={v3.mabHint}>Keep {m0(entry.topUpPerDay)} more for the remaining days.</p>}
    </li>
  );
}

export function AccountsAnalytics({ view, query, commitments = null, accountsSlot = null }: { view: AccountsAnalyticsView; query: Record<string, string | undefined>; commitments?: readonly TrackedCommitment[] | null; /** The account list, placed after the core analytics and before "More analysis". */ accountsSlot?: React.ReactNode }) {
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

      <section className={v3.clusters} id="an-keys" aria-labelledby="an-keys-title">
        <div className={v3.sectionHead}>
          <h2 id="an-keys-title" className={v3.h2}>Key numbers</h2>
          <span className={v3.h2sub}>grouped by what they tell you</span>
        </div>
        <div className={v3.clusterGrid}>
          <Cluster title="Cushion" sub="How long your money lasts">
            <Lens eyebrow="Cash runway" value={view.runwayMonths === null ? "—" : `${view.runwayMonths.toFixed(1)} mo`} meter={view.runwayMonths === null ? null : Math.min(1, view.runwayMonths / 12)} sub="Balance ÷ avg monthly out, last 6 full months" tone={view.runwayMonths !== null && view.runwayMonths < 3 ? "warn" : undefined} />
            <Lens eyebrow="Idle cash" value={m0(view.insights.idleCash)} sub="Above 6 months of average spending, earning nothing" />
            <Lens eyebrow="Avg daily balance" value={m0(view.insights.avgDailyBalance)} sub="Last 90 days, all accounts" />
          </Cluster>
          <Cluster title="Flow" sub="What comes in and goes out">
            <Lens eyebrow="Savings rate · 12M" value={pct(view.insights.savingsRate12m)} meter={view.insights.savingsRate12m === null ? null : Math.max(0, Math.min(1, view.insights.savingsRate12m))} sub="Net ÷ money in" />
            <Lens
              eyebrow={`Spending pace · day ${view.pace.day}`}
              value={m0(view.pace.monthToDate)}
              sub={<>{view.pace.change === null ? "Nothing spent by this day last month" : <span className={view.pace.change > 0 ? styles.down : styles.up}>{view.pace.change > 0 ? "▲" : "▼"} {pct(Math.abs(view.pace.change))}</span>}{view.pace.change === null ? "" : " vs same day last month"} · on pace for <span className={styles.num}>{m0(view.pace.projected)}</span></>}
              tone={view.pace.change !== null && view.pace.change > 0.1 ? "warn" : undefined}
            />
            <Lens
              eyebrow="Salary"
              value={view.salary ? `Day ${view.salary.dayOfMonth}` : "Not detected"}
              sub={view.salary ? `${m0(view.salary.typical)} typical · ${pct(view.salary.spent7)} gone in 7 days, ${pct(view.salary.spent15)} in 15` : "Needs a regular credit in two or more months"}
            />
          </Cluster>
          <Cluster title="Leakage" sub="Money lost or left on the table">
            <Lens eyebrow="Interest earned · 12M" value={m0(view.insights.interest12m)} sub={view.insights.interest12m === "0" && view.insights.idleCash !== "0" ? `Nothing booked to interest. The ${m0(view.insights.idleCash)} above could earn it.` : "Income:Investing:Interest"} tone={view.insights.interest12m === "0" ? undefined : "up"} />
            <Lens
              eyebrow="Charges & bounces · 12M"
              value={m0(view.charges.combinedTotal)}
              sub={`${view.charges.charges.count} charge${view.charges.charges.count === 1 ? "" : "s"} · ${view.charges.bounces.count} bounce${view.charges.bounces.count === 1 ? "" : "s"}`}
              tone={view.charges.bounces.count > 0 ? "down" : undefined}
              tag={view.charges.charges.count + view.charges.bounces.count === 0 ? "Clean" : undefined}
            />
          </Cluster>
        </div>
      </section>

      <div className={styles.grid2}>
        <Card id="an-cf" eyebrow="Last 12 months" title="Cash flow">
          <CashFlowTotals totals={view.cashFlowTotals} />
          <CashFlowChart months={view.cashFlow} />
          <p className={styles.note}>Transfers between your own accounts are left out.</p>
        </Card>
        <Card id="an-health" eyebrow="Weights shown" title="Money health">
          <div className={v3.healthBody}>
            <HealthRing score={view.health.score} parts={view.health.parts} />
            <ul className={v3.healthParts}>
              {view.health.parts.map((p) => (
                <li key={p.part}>
                  <span className={v3.healthLabel}>{p.label}</span>
                  <span className={`${v3.num} ${v3.healthWeight}`}>×{p.weight}</span>
                  <span className={`${v3.num} ${v3.healthScore}`}>{p.score === null ? "n/a" : p.score}</span>
                  <Bar share={p.score === null ? 0 : p.score / 100} tone={p.score === null ? "muted" : "accent"} />
                </li>
              ))}
            </ul>
          </div>
          <p className={styles.note}>
            Ring segments are sized by weight and filled by score. Parts marked n/a have no data; their weight is spread over the rest.
            {view.stability &&
              ` Stability ${view.stability.score}: ${view.stabilityWeights.inflow} × steady income (CV ${view.stability.cvIn.toFixed(2)}) + ${view.stabilityWeights.outflow} × steady spending (CV ${view.stability.cvOut.toFixed(2)}) + ${view.stabilityWeights.positiveMonths} × ${view.stability.positiveMonths}/${view.stability.months} months net positive.`}
          </p>
        </Card>
      </div>

      <Card id="an-mab" eyebrow="This month" title="Minimum balance" wide>
        {view.mab.length === 0 ? (
          <p className={styles.note}>No bank accounts.</p>
        ) : (
          <ul className={v3.mabGrid}>
            {view.mab.map((a) => (
              <MinimumStrip key={a.accountId} entry={a} />
            ))}
          </ul>
        )}
        <p className={styles.note}>◆ projected month-end average · │ needed minimum. Set a minimum on the account&apos;s page.</p>
      </Card>

      {accountsSlot}

      <div className={v3.moreHead}>
        <h2 className={v3.h2}>More analysis</h2>
        <span className={v3.h2sub}>spending, repeats and cash</span>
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

