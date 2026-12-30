/**
 * Platforms as connections (mockup Platforms.dc). Server component; the per-platform
 * edit/archive menu is passed in by the route so this file stays route-agnostic.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { InstitutionMark } from "@/ui/provider-picker";
import { DateText, HeroMoney, MoneyText, SignedMoney, SourcedValue, Unavailable } from "./platform-figures";
import type { PlatformConnectionCard, PlatformConnectionsView, PlatformIdleEntry } from "./platform-connections-reader";
import type { PlatformFreshnessStatus } from "./platform-position-metrics";
import { widthStep as step } from "./platform-width-step";
import s from "./platform.module.css";

const STATUS: Readonly<Record<PlatformFreshnessStatus, { label: string; tone: string; fill: string }>> = {
  CURRENT: { label: "Prices current", tone: s.up, fill: s.fillUp },
  STALE: { label: "Price stale", tone: s.warn, fill: s.fillWarn },
  UNPRICED: { label: "Needs a price", tone: s.down, fill: s.fillDown },
};

export interface PlatformConnectionsSlots {
  readonly addPlatform: ReactNode;
  readonly actionsFor: (entry: { platformId: string; name: string; kind: PlatformIdleEntry["kind"]; sellSpread: string; isArchived: boolean; canDelete: boolean; compact?: boolean }) => ReactNode;
}

export function PlatformConnectionsView({ view, slots }: { view: PlatformConnectionsView; slots: PlatformConnectionsSlots }) {
  const hasHoldings = view.holdings > 0;
  return (
    <div className={s.stack}>
      {hasHoldings ? (
        <section className={s.hero} aria-label="Where your investments are held">
          <div className={s.heroMain}>
            <div className={s.heroBody}>
              <span className={s.eyebrow}>Held across {view.platformsInUse} platform{view.platformsInUse === 1 ? "" : "s"}{view.unassignedHoldings > 0 ? " + unassigned" : ""}</span>
              <p className={`${s.heroValue} ${s.heroValueXl} ${s.num}`}>
                <span className={s.srOnly}>Platforms, market value of held units: </span>
                <SourcedValue value={view.totalValue} render={(v) => <HeroMoney value={v} />} showReason />
              </p>
              <p className={s.sub}>
                <span>{view.statusCounts.CURRENT} prices current</span><span aria-hidden>·</span>
                <span>{view.statusCounts.STALE} stale price</span><span aria-hidden>·</span>
                <span>{view.statusCounts.UNPRICED} need a price</span><span aria-hidden>·</span>
                <span><SourcedValue value={view.foreignSharePercent} render={(v) => `${v.toFixed(0)}%`} /> held outside INR</span>
              </p>
              {view.shares.length > 0 && (
                <div className={s.shareBar} role="img" aria-label={`Share by platform: ${view.shares.map((x) => `${x.name} ${x.percent.toFixed(0)}%`).join(", ")}`}>
                  {view.shares.map((x) => (
                    <span key={x.platformId} className={s.shareSeg} data-w={step(x.percent)} title={`${x.name} ${x.percent.toFixed(1)}%`}>
                      {!x.isUnassigned && x.percent >= 3 && <InstitutionMark institution={x.name} size={14} />}
                    </span>
                  ))}
                </div>
              )}
              <p className={`${s.fine} ${s.mt8}`}>
                Share by platform.{view.largest ? ` Largest: ${view.largest.name} ${view.largest.percent.toFixed(0)}%.` : ""} Value counts held units only; sale proceeds and dividends are returns, not worth.
              </p>
            </div>
          </div>
          <ul className={s.side}>
            <li className={s.sideItem}>
              <span><span className={s.eyebrow}>Custody risk</span><span className={s.sideText}>Largest platform under 40% is low</span></span>
              <span className={`${s.sideScore} ${view.custodyRisk.ok ? (view.custodyRisk.value === "Low" ? s.up : view.custodyRisk.value === "Medium" ? s.warn : s.down) : ""}`}>
                <SourcedValue value={view.custodyRisk} render={(v) => v} />
              </span>
            </li>
            <li className={s.sideItem}>
              <span>
                <span className={s.eyebrow} title={view.yearLabel}>Charges paid FY</span>
                <span className={s.sideText}><SourcedValue value={view.chargesRateInYear} render={(v) => `${v.toFixed(2)}% of traded value`} /></span>
              </span>
              <span className={s.sideScore}><SourcedValue value={view.chargesInYear} render={(v) => <MoneyText value={v} />} /></span>
            </li>
            <li className={s.sideItem}>
              <span><span className={s.eyebrow}>Data freshness</span><span className={s.sideText}>Weighted by value</span></span>
              <span className={`${s.sideScore} ${s.accent}`}><SourcedValue value={view.freshPercent} render={(v) => `${v}%`} /></span>
            </li>
          </ul>
        </section>
      ) : (
        <section className={`${s.panel} ${s.panelPad}`}>
          <h2 className={s.h2}>Nothing held on any platform yet</h2>
          <p className={s.fine}>Choose a platform on a holding and it appears here with its value, grade and what it earned you.</p>
          <div className={s.mt14}>{slots.addPlatform}</div>
        </section>
      )}

      {hasHoldings && (
        <section className={`${s.stack} ${s.gap14}`} aria-labelledby="connected-heading">
          <div className={s.sectionHead}>
            <h2 id="connected-heading" className={s.h2}>Connected</h2>
            <span className={s.headNote}>Grade = price freshness, cost, and how much rides on it</span>
            <div className={s.sectionTools}>
              <nav aria-label="Platform kind" className={s.chips}>
                <Link href="/platforms" className={`${s.chip} ${s.chipSm}`} aria-current={view.selectedKind === null ? "true" : undefined} scroll={false}>All</Link>
                {view.kinds.map((k) => (
                  <Link key={k.kind} href={`/platforms?kind=${k.kind}`} className={`${s.chip} ${s.chipSm}`} aria-current={view.selectedKind === k.kind ? "true" : undefined} scroll={false}>
                    {k.label} · {k.count}
                  </Link>
                ))}
              </nav>
              {slots.addPlatform}
            </div>
          </div>
          {view.cards.length === 0 ? (
            <p className={s.empty}>{view.selectedKind === "OVERSEAS" ? "No platform holds non-INR units." : "No platform of this kind holds anything."} <Link href="/platforms">Show all</Link></p>
          ) : (
            <ul className={s.cards}>
              {view.cards.map((card) => <ConnectionCard key={card.platformId} card={card} actions={card.isUnassigned ? null : slots.actionsFor({ platformId: card.platformId, name: card.name, kind: card.kind, sellSpread: card.sellSpread, isArchived: card.isArchived, canDelete: false, compact: true })} />)}
            </ul>
          )}
        </section>
      )}

      {(view.idle.length > 0 || view.archived.length > 0) && (
        <section className={s.twoUp}>
          <div className={`${s.panel} ${s.panelPad}`}>
            <span className={s.eyebrow}>Registered, holding nothing · {view.idle.length}</span>
            {view.idle.length === 0 ? <p className={s.fine}>Every registered platform holds something.</p> : (
              <ul className={s.idleList}>
                {view.idle.map((entry) => (
                  <li key={entry.platformId} className={s.idleItem}>
                    <span className={`${s.logoBoxSm} ${s.logoBoxXs}`}><InstitutionMark institution={entry.name} size={18} /></span>
                    <span className={s.t9}>{entry.name}</span><span>· {entry.kindLabel}</span>
                    <span>{slots.actionsFor({ platformId: entry.platformId, name: entry.name, kind: entry.kind, sellSpread: entry.sellSpread, isArchived: false, canDelete: true, compact: true })}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className={`${s.panel} ${s.panelPad}`}>
            <span className={s.eyebrow}>Archived · {view.archived.length}</span>
            {view.archived.length === 0 ? <p className={s.fine}>Nothing archived.</p> : (
              <ul className={s.idleList}>
                {view.archived.map((entry) => (
                  <li key={entry.platformId} className={s.idleItem}>
                    <span className={`${s.logoBoxSm} ${s.logoBoxXs}`}><InstitutionMark institution={entry.name} size={18} /></span>
                    <span className={s.t7}>{entry.name}</span><span>· {entry.holdings} holding{entry.holdings === 1 ? "" : "s"} · history kept</span>
                    <span>{slots.actionsFor({ platformId: entry.platformId, name: entry.name, kind: entry.kind, sellSpread: entry.sellSpread, isArchived: true, canDelete: entry.holdings === 0, compact: true })}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function ConnectionCard({ card, actions }: { card: PlatformConnectionCard; actions: ReactNode }) {
  const status = STATUS[card.status];
  const href = `/investments/platform/${encodeURIComponent(card.platformId)}`;
  return (
    <li className={s.card}>
      <div className={s.cardTop}>
        <span className={s.logoBoxSm}>{card.isUnassigned ? <span aria-hidden className={s.t5}>?</span> : <InstitutionMark institution={card.name} size={22} />}</span>
        <Link href={href} className={s.cardName}>
          <span className={s.cardTitle}>{card.name}</span>
          <span className={s.cardKind}>{card.kindLabel ?? "No platform recorded"} · {card.holdings} holding{card.holdings === 1 ? "" : "s"}</span>
        </Link>
        {card.grade.ok
          ? <span className={`${s.tag} ${card.grade.score >= 80 ? s.up : card.grade.score >= 60 ? s.accent : s.warn}`} title={card.grade.factors.map((f) => `${f.label}: ${f.score.ok ? f.score.value : "n/a"} — ${f.detail}`).join("\n")}>{card.grade.letter}<span className={s.srOnly}> grade</span></span>
          : <Unavailable reason={card.grade.reason} />}
      </div>
      <div className={s.cardValueRow}>
        <span className={s.cardValue}><SourcedValue value={card.heldValue} render={(v) => <MoneyText value={v} />} /></span>
        <span className={`${s.cardShare} ${s.num}`}>{card.sharePercent !== null ? `${card.sharePercent.toFixed(0)}% of total` : "—"}</span>
      </div>
      <div className={s.cardTags}>{card.groups.map((g) => <span key={g} className={`${s.tag} ${s.tagMuted}`}>{g}</span>)}{card.isOverseas && <span className={`${s.tag} ${s.tagMuted}`}>Overseas</span>}</div>
      <p className={s.cardReturn}>
        Earned you <SourcedValue value={card.totalReturn} render={(v) => <SignedMoney value={v} />} /> · realised, net of charges <SourcedValue value={card.realised} render={(v) => <SignedMoney value={v} />} />
      </p>
      <p className={s.cardReturn}>Charges paid FY <SourcedValue value={card.chargesInYear} render={(v) => <MoneyText value={v} />} /></p>
      <div className={s.cardGap} />
      <div className={s.cardFoot}>
        <div className={s.cardStatus}>
          <span>{card.latestPricedOn ? <>Priced <DateText value={card.latestPricedOn} /></> : "No price on record"}</span>
          <span className={`${status.tone} ${s.bold}`}>{status.label}</span>
        </div>
        <div className={s.meter} role="img" aria-label={card.freshPercent !== null ? `${card.freshPercent}% of value freshly priced` : "Freshness unavailable"}>
          <span className={`${s.meterFill} ${status.fill}`} data-w={step(card.freshPercent ?? 0)} />
        </div>
        <div className={s.cardActions}>
          {actions}
          <Link href={href} className={s.linkGhost}>Holdings →</Link>
        </div>
      </div>
    </li>
  );
}
