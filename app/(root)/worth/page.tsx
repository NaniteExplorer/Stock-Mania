import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { count, rupee } from "@/core/format";
import { todayInIST } from "@/core/time/today";
import { Page as PageShell, Panel } from "../../../components/ui/page-shell";
import { Banner } from "../../../components/ui/banner";
import { FigureText } from "../../../components/ui/data-cell";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { WorthChart } from "./_components/worth-chart";
import { LiquidityBucketSheet, type LiquidityBucketSheetLine } from "./_components/liquidity-bucket-sheet";
import { AllocationShareFormatter, LiquidityBucketBuilder, type LiquidityBucketKey, type LiquidityBucketLine } from "./_model/liquidity-bucket-builder";
import { WorthViewState, type WorthPanel } from "./_model/worth-view-state";
import { chartBars, chartHref, parseLine, parseRange, RANGE_SPAN, RANGES } from "../_shared/worth-chart/worth-chart-model";
import styles from "./_components/worth.module.css";

export const metadata: Metadata = { title: "Worth" };

const SEGMENT: Record<LiquidityBucketKey, string> = { SHORT: styles.segShort, MID: styles.segMid, LONG: styles.segLong, LIABILITIES: styles.segLiabilities };

/**
 * Worth: one hero figure (Net or Total), a split bar, four liquidity-bucket cards
 * that open read-only sheets, and a reallocation dialog per line. Lines with no horizon are left
 * out of both figures and named in a banner rather than guessed.
 */
export default async function WorthPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const params = await searchParams;
  const url = WorthViewState.parse(params);
  const range = parseRange(typeof params.range === "string" ? params.range : undefined);
  const line = parseLine(url.basis);
  const userId = await currentUserId();
  await ensureSeeded(userId);

  const today = todayInIST();
  const { plans } = services();
  const [result, history] = await Promise.all([
    plans.worth.execute({ userId, asOf: today }),
    plans.worthHistory.execute({ userId, asOf: today, months: RANGE_SPAN[range].months, step: RANGE_SPAN[range].step }),
  ]);
  if (!result.ok) throw new Error(result.error.message);
  const points = history.ok ? history.value : [];
  const first = points[0], last = points[points.length - 1];
  const delta = first && last ? (line === "net" ? last.net.minus(first.net) : last.total.minus(first.total)) : null;
  const keep = { basis: typeof params.basis === "string" ? params.basis : undefined, range: typeof params.range === "string" ? params.range : undefined, worth: url.basis };
  const { breakdown: b, lines, atCostCount } = result.value;
  const familyCount = await services().familyHeld.count(userId).catch(() => 0);

  const builder = new LiquidityBucketBuilder();
  const share = new AllocationShareFormatter();
  const buckets = builder.build(b, lines);
  const unclassified = builder.unclassified(lines);
  const liabilities = b.nearLiabilities.plus(b.longLiabilities);
  const isNet = url.basis === "net";
  const toSheet = (key: WorthPanel, items: readonly LiquidityBucketLine[]): LiquidityBucketSheetLine[] =>
    items.map((item) => ({ key: item.key, kind: item.kind, id: item.id, name: item.name, note: item.note, value: rupee(item.value), reallocateHref: url.reallocateHref(key, item) }));
  const reallocationIn = (key: WorthPanel) => (url.panel === key ? url.reallocation : null);

  return (
    <PageShell>
      <section className={styles.hero} aria-labelledby="worth-hero-label">
        <div className={styles.heroTop}>
          <h1 id="worth-hero-label" className={styles.eyebrow}>{isNet ? "Net worth" : "Total worth"}</h1>
          <nav className={styles.toggle} aria-label="Worth figure">
            <Link href={url.basisHref("net")} className={styles.chip} aria-current={isNet}>NET</Link>
            <Link href={url.basisHref("total")} className={styles.chip} aria-current={!isNet}>TOTAL</Link>
          </nav>
        </div>
        <p className={styles.heroFigure}>{rupee(isNet ? b.net : b.total)}</p>
        <p className={styles.heroSub}>
          {isNet
            ? <>Short and Mid, less {rupee(b.nearLiabilities)} of liabilities. Retirement money is kept out.</>
            : <>Everything, including {rupee(b.long)} kept for retirement{b.longLiabilities.isZero ? "" : <>, less {rupee(b.longLiabilities)} of long loans</>}.</>}
        </p>
        <div className={styles.bar} role="img"
          aria-label={`Short ${rupee(b.short)}, Mid ${rupee(b.mid)}, Long ${rupee(b.long)}, liabilities ${rupee(liabilities)}`}>
          {buckets.map((v) => v.shareBasisPoints > 0 && <span key={v.key} className={SEGMENT[v.key]} style={{ width: `${v.shareBasisPoints / 100}%` }} />)}
        </div>
      </section>

      {familyCount > 0 && <p className={styles.muted}><Link href="/family" className={styles.textLink}>Bought for family: {count(familyCount, familyCount === 1 ? "item" : "items")} · not counted →</Link></p>}

      {lines.length === 0 ? (
        <Panel title="Nothing to count yet">
          <p className={styles.muted}>Add an account or a holding and it will appear here under Short, Mid or Long.</p>
          <Link href="/accounts" className={styles.textLink}>Add an account</Link>
        </Panel>
      ) : (
        <>
          {(b.unclassifiedCount > 0 || atCostCount > 0) && (
            <Banner tone="warning" title="Some of your worth is not fully counted">
              {b.unclassifiedCount > 0 && (
                <p>
                  {count(b.unclassifiedCount, b.unclassifiedCount === 1 ? "item has" : "items have")} no horizon ({rupee(b.unclassified)}), so{" "}
                  {b.unclassifiedCount === 1 ? "it is" : "they are"} left out of both figures.{" "}
                  <LiquidityBucketSheet open={url.panel === "NONE"} openHref={url.panelHref("NONE")} closeHref={url.panelHref(null)}
                    className={styles.textLink} trigger="Choose Short, Mid or Long →" title="No horizon yet"
                    summary={<>Left out of Net and Total until you choose one · {rupee(b.unclassified)}</>}
                    lines={toSheet("NONE", unclassified)} reallocation={reallocationIn("NONE")} />
                </p>
              )}
              {atCostCount > 0 && (
                <p>{count(atCostCount, atCostCount === 1 ? "holding is" : "holdings are")} valued at cost because no price was found.</p>
              )}
            </Banner>
          )}

          <ul className={styles.cards} aria-label="Where your worth sits">
            {buckets.map((v) => (
              <li key={v.key}>
                <LiquidityBucketSheet open={url.panel === v.key} openHref={url.panelHref(v.key)} closeHref={url.panelHref(null)}
                  className={styles.card} title={v.title}
                  summary={<>{v.meaning} · {rupee(v.total)} · {count(v.lines.length, v.lines.length === 1 ? "line" : "lines")}</>}
                  lines={toSheet(v.key, v.lines)} reallocation={reallocationIn(v.key)}
                  trigger={<>
                    <span className={styles.eyebrow}>{v.title}</span>
                    <span className={styles.cardValue}><FigureText value={v.total} /></span>
                    <span className={styles.muted}>{share.percent(v.shareBasisPoints)} · {count(v.lines.length, v.lines.length === 1 ? "line" : "lines")}</span>
                  </>} />
              </li>
            ))}
          </ul>

          <div className={styles.notes}>
            <p className={styles.note}>
              <span className={styles.strong}>{rupee(b.short)}</span> sits in Short — money you could reach this year.
            </p>
            <p className={styles.note}>
              How is this counted? Short + Mid − Liabilities = Net. Net + Long = Total. Each line sits in a horizon by its type until you reallocate it.
            </p>
          </div>

          {points.length > 1 && (
            <WorthChart
              bars={chartBars(points, line)}
              line={line}
              rangeName={RANGE_SPAN[range].name}
              rangeLinks={RANGES.map((r) => ({ label: r, href: chartHref(keep, { range: r }, "/worth"), current: r === range }))}
              lineLinks={[
                { label: "NET", href: chartHref(keep, { worth: "net" }, "/worth"), current: line === "net" },
                { label: "TOTAL", href: chartHref(keep, { worth: "total" }, "/worth"), current: line === "total" },
              ]}
              change={delta ? <><FigureText value={delta} tone="change" /> over {RANGE_SPAN[range].name}. Today&apos;s Short / Mid / Long choices are applied to every month.</> : null}
            />
          )}
        </>
      )}
    </PageShell>
  );
}
