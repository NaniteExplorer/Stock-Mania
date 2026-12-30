/**
 * Domain › Platform (mockups Platform.dc / MobilePlatform.dc). Server component:
 * every row expands with a native <details>, so lots open without client JS.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { count, percentage } from "@/core/format";
import { InstitutionMark } from "@/ui/provider-picker";
import { DateText, HeldFor, HeroMoney, MoneyText, SignedMoney, SourcedValue, Unavailable } from "./platform-figures";
import type { PlatformHoldingRow, PlatformHoldingSort, PlatformHoldingsView } from "./platform-holdings-reader";
import type { PlatformGrade } from "./platform-grade-calculator";
import { widthStep as step } from "./platform-width-step";
import s from "./platform.module.css";

const SORTS: readonly { readonly key: PlatformHoldingSort; readonly label: string }[] = [
  { key: "rating", label: "Rating" },
  { key: "value", label: "Value" },
  { key: "return", label: "Return" },
  { key: "name", label: "Name" },
];

export function PlatformDetailView({ view, sort }: { view: PlatformHoldingsView; sort: PlatformHoldingSort }) {
  const base = `/investments/platform/${encodeURIComponent(view.platformId)}`;
  const href = (params: { group?: string | null; sort?: PlatformHoldingSort; platformId?: string }) => {
    const query = new URLSearchParams();
    const group = params.group === undefined ? view.group : params.group;
    if (group) query.set("group", group);
    const nextSort = params.sort ?? sort;
    if (nextSort !== "value") query.set("sort", nextSort);
    const path = params.platformId ? `/investments/platform/${encodeURIComponent(params.platformId)}` : base;
    const qs = query.toString();
    return qs ? `${path}?${qs}` : path;
  };
  const scope = view.groupLabel ? `${view.groupLabel} on ${view.platformName}` : view.platformName;
  const recordHref = view.holdings.length === 1 ? `/investments/${view.holdings[0].instrumentId}/record` : "/investments/new";

  return (
    <div className={s.stack}>
      <p className={s.crumbs}>
        <Link href="/investments">Investments</Link>
        <span aria-hidden>/</span>
        {view.groupLabel && (<><Link href={href({ group: view.group, sort: "value" })}>{view.groupLabel}</Link><span aria-hidden>/</span></>)}
        <span className={s.t9} aria-current="page">{view.platformName}</span>
      </p>

      <nav aria-label={view.groupLabel ? `${view.groupLabel} platforms` : "Platforms"} className={s.chips}>
        <span className={s.eyebrow}>{view.groupLabel ? `${view.groupLabel} on` : "Held on"}</span>
        <Link href="/investments" className={s.chip}>
          All · <SourcedValue value={view.domainValue} render={(v) => <MoneyText value={v} compactForm />} />
        </Link>
        {view.switcher.map((option) => (
          <Link key={option.platformId} href={href({ platformId: option.platformId })} className={s.chip} aria-current={option.current ? "page" : undefined}>
            {!option.isUnassigned && <InstitutionMark institution={option.name} size={16} />}
            {option.name} · <SourcedValue value={option.heldValue} render={(v) => <MoneyText value={v} compactForm />} />
          </Link>
        ))}
        <Link href="/platforms" className={`${s.chip} ${s.chipDashed}`}>+ Link platform</Link>
      </nav>

      {view.groups.length > 1 && (
        <nav aria-label="Asset class" className={s.chips}>
          <Link href={href({ group: null })} className={s.chip} aria-current={view.group === null ? "page" : undefined}>All classes</Link>
          {view.groups.map((g) => (
            <Link key={g.group} href={href({ group: g.group })} className={s.chip} aria-current={g.group === view.group ? "page" : undefined}>
              {g.label} · {g.holdings}
            </Link>
          ))}
        </nav>
      )}

      <section className={s.hero} aria-label={`${scope} summary`}>
        <div className={s.heroMain}>
          {!view.isUnassigned && <span className={s.logoBox}><InstitutionMark institution={view.platformName} size={34} /></span>}
          <div className={s.heroBody}>
            <span className={s.eyebrow}>{scope} · {count(view.holdings.length)} holding{view.holdings.length === 1 ? "" : "s"}{view.latestPricedOn ? <> · priced <DateText value={view.latestPricedOn} /></> : null}</span>
            <h1 className={`${s.heroValue} ${s.num}`}>
              <span className={s.srOnly}>{scope}, current value: </span>
              <SourcedValue value={view.heldValue} render={(v) => <HeroMoney value={v} />} showReason />
            </h1>
            <p className={s.sub}>
              <span>Today <SourcedValue value={view.dayChange} render={(v) => <SignedMoney value={v} />} /></span>
              <span aria-hidden>·</span>
              <span>invested <SourcedValue value={view.openCost} render={(v) => <MoneyText value={v} />} /></span>
              <span aria-hidden>·</span>
              <span>unrealised <SourcedValue value={view.unrealised} render={(v) => <SignedMoney value={v} rate={view.unrealisedRate.ok ? view.unrealisedRate.value : null} />} /></span>
              <span aria-hidden>·</span>
              <span className={view.unpricedCount > 0 ? s.down : view.staleCount > 0 ? s.warn : undefined}>{view.unpricedCount > 0 ? `${view.unpricedCount} unpriced` : view.staleCount > 0 ? `${view.staleCount} on a stale price` : "every holding priced"}</span>
            </p>
            <div className={s.tiles}>
              <Tile label="XIRR · platform">
                <SourcedValue value={view.xirr} render={(v) => percentage(v, 1)} showReason />
              </Tile>
              <Tile label="Realised FY" title={`${view.yearLabel}, net of charges`}>
                <SourcedValue value={view.realisedInYear} render={(v) => <SignedMoney value={v} />} showReason />
              </Tile>
              <Tile label="Dividends FY" title={`${view.yearLabel}, gross of TDS`}>
                <SourcedValue value={view.dividendsInYear} render={(v) => <MoneyText value={v} />} showReason />
              </Tile>
              <Tile label="Charges FY" title={`${view.yearLabel}, buy and sell charges`}>
                <SourcedValue value={view.chargesInYear} render={(v) => <MoneyText value={v} />} showReason />
              </Tile>
            </div>
            <p className={s.sub}>
              <span>Total returns (lifetime)</span>
              <SourcedValue value={view.totalReturn} render={(v) => <SignedMoney value={v} rate={view.totalReturnRate.ok ? view.totalReturnRate.value : null} />} />
              <span className={s.t7}>· realised <SourcedValue value={view.realised} render={(v) => <SignedMoney value={v} />} /> · income <SourcedValue value={view.income} render={(v) => <MoneyText value={v} />} /></span>
              <span className={s.t7}>· worth counts held units only; realised and income are returns</span>
            </p>
          </div>
        </div>
        <ul className={s.side}>
          <li className={s.sideItem}>
            <span><span className={s.eyebrow}>Platform grade</span><span className={s.sideText}>Sync, cost, concentration</span></span>
            <GradeMark grade={view.grade} />
          </li>
          <li className={s.sideItem}>
            <span><span className={s.eyebrow}>Alpha vs Nifty</span><span className={s.sideText}>Mirror of these buys</span></span>
            <span className={s.sideScore}><SourcedValue value={view.alpha} render={(v) => <SignedMoney value={v} />} /></span>
          </li>
          <li className={s.sideItem}>
            <span>
              <span className={s.eyebrow}>Last sync</span>
              <span className={s.sideText}><Link href="/imports">Contract notes</Link> · last trade on record</span>
            </span>
            <span className={`${s.sideScore} ${s.sideScoreText}`}>
              {view.lastTradeOn ? <DateText value={view.lastTradeOn} /> : <Unavailable reason="No broker sync, and no trade recorded on this platform yet" />}
            </span>
          </li>
        </ul>
      </section>

      <section className={s.split}>
        <div className={s.panel}>
          <div className={s.panelHead}>
            <div className={s.headTitle}>
              <h2 className={s.h2}>Holdings</h2>
              <span className={s.headNote}>Rated A–E by the Kosh scorecard · net of charges · tap a row for its lots</span>
            </div>
            <nav aria-label="Sort holdings" className={s.sortBar}>
              {SORTS.map((option) => (
                <Link key={option.key} href={href({ sort: option.key })} className={s.chip} aria-current={option.key === sort ? "true" : undefined} scroll={false}>
                  Sort · {option.label}
                </Link>
              ))}
            </nav>
          </div>
          <div className={`${s.rowGrid} ${s.rowHead}`} aria-hidden>
            <span>Holding</span><span className={s.colRating}>Kosh rating</span><span className={`${s.right} ${s.colQty}`}>Qty</span>
            <span className={s.right}>Value</span><span className={`${s.right} ${s.colPl}`}>P&amp;L</span><span className={`${s.right} ${s.colWeight}`}>Weight</span><span className={`${s.right} ${s.colTerm}`}>LT / ST</span>
          </div>
          {view.holdings.length === 0 ? (
            <p className={s.empty}>
              Nothing {view.groupLabel ? `in ${view.groupLabel.toLowerCase()} ` : ""}is held on {view.platformName} today.{" "}
              {view.group ? <Link href={href({ group: null })}>Show every class</Link> : <Link href="/investments/new">Add a holding</Link>}
            </p>
          ) : (
            view.holdings.map((row) => <HoldingRow key={row.instrumentId} row={row} />)
          )}
        </div>

        <aside className={s.aside} aria-label="Holding insights">
          <div className={`${s.panel} ${s.panelPad}`}>
            <span className={s.eyebrow}>Holding scorecard</span>
            <p className={`${s.fine} ${s.mt8}`}>
              <Unavailable reason={view.scorecard.ok ? "" : view.scorecard.reason} showReason />
            </p>
            <p className={s.fine}>Scores use public price and filing data. Not advice.</p>
          </div>
          <div className={`${s.panel} ${s.panelPad}`}>
            <span className={s.eyebrow}>Sector concentration</span>
            {view.sectors.ok ? null : <p className={`${s.fine} ${s.mt8}`}><Unavailable reason={view.sectors.reason} showReason /></p>}
            {view.concentration.length === 0 ? (
              <p className={s.fine}><Unavailable reason="Concentration needs a price for every holding here" showReason /></p>
            ) : (
              <>
                <div className={s.stackBar} role="img" aria-label={view.concentration.map((c) => `${c.label} ${c.percent.toFixed(1)}%`).join(", ")}>
                  {view.concentration.map((c, i) => <span key={c.label} className={s[`seg${Math.min(i, 4)}`]} data-w={step(c.percent)} />)}
                </div>
                <p className={s.legend}>{view.concentration.map((c) => `${c.label} ${c.percent.toFixed(1)}%`).join(" · ")}</p>
                {view.concentration[0] && view.concentration[0].label !== "Other" && view.concentration[0].percent > 30 && (
                  <p className={`${s.fine} ${s.mt8}`}><span className={s.warn}>{view.concentration[0].label} is {view.concentration[0].percent.toFixed(1)}% of this platform</span></p>
                )}
              </>
            )}
          </div>
          <Link href={recordHref} className={s.cta}>Record trade</Link>
        </aside>
      </section>
    </div>
  );
}

function Tile({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <div className={s.tile} title={title}>
      <span className={s.eyebrow}>{label}</span>
      <p className={`${s.tileValue} ${s.num}`}>{children}</p>
    </div>
  );
}

function GradeMark({ grade }: { grade: PlatformGrade }) {
  if (!grade.ok) return <span className={s.sideScore}><Unavailable reason={grade.reason} /></span>;
  return (
    <span className={s.gradeLetter} title={grade.factors.map((f) => `${f.label}: ${f.score.ok ? f.score.value : "n/a"} — ${f.detail}`).join("\n")}>
      {grade.letter}<span className={s.srOnly}> grade, score {grade.score} of 100</span>
    </span>
  );
}

function HoldingRow({ row }: { row: PlatformHoldingRow }) {
  const lt = row.ladder.longTermQuantity.toDecimalString();
  const st = row.ladder.shortTermQuantity.toDecimalString();
  const termText = row.ladder.slabOnly ? "Slab" : `${lt} / ${st}`;
  return (
    <details className={s.holding}>
      <summary className={s.rowGrid}>
        <span>
          <span className={s.caret} aria-hidden>›</span>
          <span className={s.holdingName}>{row.name}</span>
          <span className={s.holdingMeta}>
            {row.groupLabel}
            {row.averageCost ? <> · avg <MoneyText value={row.averageCost} digits={2} /></> : null}
            {row.lastPrice ? <> · LTP <MoneyText value={row.lastPrice} digits={2} /></> : " · no price"}
            {row.isStale ? " · stale" : ""}
          </span>
          <span className={s.mobileMeta}>
            {row.quantity.toDecimalString()} · {row.weight !== null ? `${row.weight.toFixed(1)}%` : "—"} · {row.ladder.slabOnly ? "slab" : `LT ${lt} · ST ${st}`}
          </span>
        </span>
        <span className={s.colRating}><span className={s.srOnly}>Kosh rating: </span><Unavailable reason={row.rating.ok ? "" : row.rating.reason} /></span>
        <span className={`${s.right} ${s.num} ${s.t7} ${s.colQty}`}><span className={s.srOnly}>Quantity: </span>{row.quantity.toDecimalString()}</span>
        <span className={`${s.right} ${s.t9} ${s.bold}`}>
          <span className={s.srOnly}>Value: </span><SourcedValue value={row.heldValue} render={(v) => <MoneyText value={v} />} />
          <span className={`${s.mobileMeta}`}><SourcedValue value={row.unrealised} render={(v) => <SignedMoney value={v} rate={row.unrealisedRate} />} /></span>
        </span>
        <span className={`${s.right} ${s.colPl}`}>
          <span className={s.srOnly}>Profit and loss: </span><SourcedValue value={row.unrealised} render={(v) => <SignedMoney value={v} />} />
          {row.unrealisedRate && <span className={s.smallLine}>{percentage(row.unrealisedRate, 1)}</span>}
        </span>
        <span className={`${s.right} ${s.num} ${s.t7} ${s.colWeight}`}><span className={s.srOnly}>Weight: </span>{row.weight !== null ? `${row.weight.toFixed(1)}%` : "—"}</span>
        <span className={`${s.right} ${s.num} ${s.t7} ${s.colTerm} ${s.small125}`}><span className={s.srOnly}>Long term / short term units: </span>{termText}</span>
      </summary>
      <div className={s.lots}>
        <div className={s.lotGrid}>
          <span className={s.eyebrow}>Lot bought</span>
          <span className={`${s.eyebrow} ${s.right}`}>Qty left</span>
          <span className={`${s.eyebrow} ${s.right}`}>Price</span>
          <span className={`${s.eyebrow} ${s.right}`}>Held</span>
          <span className={`${s.eyebrow} ${s.right}`}>Tax status · lot P&amp;L</span>
          {row.ladder.rows.length === 0 && <span className={s.lotNote}>No open lots on record for this holding.</span>}
          {row.ladder.rows.map((lot) => (
            <LotLine key={lot.lotId} lot={lot} />
          ))}
          <span className={s.lotNote}>
            {row.sales > 0 && row.unitsSold
              ? <>Sold {row.unitsSold.toDecimalString()} units on {row.sales} date{row.sales === 1 ? "" : "s"} (FIFO) · realised, net of charges <SourcedValue value={row.realised} render={(v) => <SignedMoney value={v} />} /> · </>
              : <>Nothing sold yet · </>}
            income <SourcedValue value={row.income} render={(v) => <MoneyText value={v} />} /> · <Link href={`/investments/${row.instrumentId}`}>all trades →</Link>
          </span>
        </div>
      </div>
    </details>
  );
}

function LotLine({ lot }: { lot: PlatformHoldingRow["ladder"]["rows"][number] }) {
  const term = lot.term === "LONG_TERM" ? "Long term" : lot.term === "SHORT_TERM" ? "Short term" : "Slab rate";
  return (
    <>
      <span className={s.t9}><DateText value={lot.acquiredOn} /></span>
      <span className={`${s.right} ${s.num}`}>{lot.remaining.toDecimalString()}</span>
      <span className={`${s.right} ${s.num}`}><MoneyText value={lot.costPerUnit} digits={2} /></span>
      <span className={s.right}><HeldFor months={lot.heldMonths} /></span>
      <span className={s.right}>
        {term}
        {lot.term === "SHORT_TERM" && lot.longTermOn ? <> (LT from <DateText value={lot.longTermOn} />)</> : null}
        {" · "}
        {lot.unrealised ? <SignedMoney value={lot.unrealised} /> : <Unavailable reason="No price for this holding" />}
      </span>
    </>
  );
}
