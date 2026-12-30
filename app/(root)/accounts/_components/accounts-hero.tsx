import Link from "next/link";
import { ArrowDownRight, ArrowRight, ArrowUpRight } from "lucide-react";
import { Currency, Money } from "@/core/money";
import { formatMoney } from "@/ui/format";
import v3 from "@/ui/accounts/accounts-v3.module.css";

/**
 * The Accounts hero (money-pages-v3-redesign 1.4): the total across open
 * accounts, one bar split by account (replaces the separate "Account share"
 * card), and three quick links that each answer "what needs me?".
 *
 * Presentation only: every figure arrives computed (minor-unit strings or
 * Money); nothing here sums money.
 */

const INR = Currency.of("INR");
const money = (minor: string) => Money.fromMinor(BigInt(minor), INR);
const HUE = [v3.hue0, v3.hue1, v3.hue2, v3.hue3, v3.hue4];

export interface HeroShare {
  readonly id: string;
  readonly name: string;
  readonly balance: string;
  /** 0..1 of the total. */
  readonly share: number;
}

export interface HeroAttention {
  readonly accountId: string;
  readonly name: string;
  readonly daysBehind: number;
}

export function AccountsHero(props: {
  total: Money;
  othersLabel: string | null;
  openCount: number;
  moneyIn: Money;
  moneyOut: Money;
  /** Analytics may be unavailable; the hero still shows the total. */
  net: { thisMonth: string; lastMonth: string } | null;
  shares: readonly HeroShare[];
  healthScore: number | null;
  attention: HeroAttention | null;
  idleCash: string | null;
}) {
  const { total, net } = props;
  const [rupees, paise] = formatMoney(total).split(".");
  const delta = net ? BigInt(net.thisMonth) - BigInt(net.lastMonth) : null;
  const visible = props.shares.filter((s) => s.share > 0);

  return (
    <section className={v3.hero} aria-labelledby="accounts-total">
      <div className={v3.heroMain}>
        <p className={v3.eyebrow} id="accounts-total">
          Total across {props.openCount} open account{props.openCount === 1 ? "" : "s"}
        </p>
        <p className={`${v3.heroValue} ${v3.num}`}>
          {rupees}
          {paise && <span className={v3.paise}>.{paise}</span>}
        </p>
        {props.othersLabel && <p className={v3.sub}>Also held, not converted: <span className={v3.num}>{props.othersLabel}</span></p>}
        <p className={v3.sub}>
          <span className={v3.up}><ArrowUpRight size={13} aria-hidden /> In <span className={v3.num}>{formatMoney(props.moneyIn.abs(), 0)}</span></span>
          <span className={v3.dot} aria-hidden>·</span>
          <span className={v3.down}><ArrowDownRight size={13} aria-hidden /> Out <span className={v3.num}>{formatMoney(props.moneyOut.abs(), 0)}</span></span>
          {net && delta !== null && (
            <>
              <span className={v3.dot} aria-hidden>·</span>
              net this month <span className={`${v3.num} ${net.thisMonth.startsWith("-") ? v3.down : v3.up}`}>{formatMoney(money(net.thisMonth), 0)}</span>
              {", "}
              {delta >= 0n ? "up" : "down"} <span className={v3.num}>{formatMoney(money((delta < 0n ? -delta : delta).toString()), 0)}</span> on last month
            </>
          )}
        </p>
        <p className={v3.fine}>Transfers between your own accounts are left out of In and Out.</p>

        {visible.length > 0 && (
          <div className={v3.composition}>
            <svg className={v3.compBar} viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label="Share of the total held in each account">
              {visible.reduce<{ x: number; nodes: React.ReactNode[] }>((acc, s, i) => {
                const width = s.share * 100;
                acc.nodes.push(<rect key={s.id} x={acc.x.toFixed(3)} y="0" width={Math.max(0, width - 0.4).toFixed(3)} height="8" className={HUE[Math.min(i, HUE.length - 1)]} shapeRendering="crispEdges" />);
                acc.x += width;
                return acc;
              }, { x: 0, nodes: [] }).nodes}
            </svg>
            <ul className={v3.keys}>
              {visible.map((s, i) => (
                <li key={s.id}>
                  <span className={`${v3.key} ${HUE[Math.min(i, HUE.length - 1)]}`} aria-hidden />
                  <span className={v3.keyName}>{s.name}</span>
                  <span className={`${v3.keyValue} ${v3.num}`}>{formatMoney(money(s.balance), 0)}</span>
                  <span className={`${v3.keyPct} ${v3.num}`}>{Math.round(s.share * 100)}%</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <ul className={v3.quick} aria-label="What needs you">
        <li>
          <a href="#an-health" className={v3.quickItem}>
            <span>
              <span className={v3.eyebrow}>Money health</span>
              <span className={v3.quickText}>Weighted score across six signals</span>
            </span>
            <span className={`${v3.quickScore} ${v3.num}`}>{props.healthScore ?? "—"}</span>
          </a>
        </li>
        <li>
          {props.attention ? (
            <Link href={`/imports?account=${props.attention.accountId}#upload`} className={v3.quickItem}>
              <span>
                <span className={`${v3.eyebrow} ${v3.accent}`}>Needs you</span>
                <span className={v3.quickText}>{props.attention.name} {props.attention.daysBehind} days behind</span>
              </span>
              <ArrowRight size={16} aria-hidden />
            </Link>
          ) : (
            <span className={v3.quickItem}>
              <span>
                <span className={v3.eyebrow}>Statements</span>
                <span className={v3.quickText}>Every account is up to date</span>
              </span>
            </span>
          )}
        </li>
        <li>
          <a href="#an-keys" className={v3.quickItem}>
            <span>
              <span className={v3.eyebrow}>Opportunity</span>
              <span className={v3.quickText}>
                {props.idleCash && props.idleCash !== "0"
                  ? <><span className={v3.num}>{formatMoney(money(props.idleCash), 0)}</span> idle above 6 months of spending</>
                  : "No idle cash above 6 months of spending"}
              </span>
            </span>
            <ArrowRight size={16} aria-hidden />
          </a>
        </li>
      </ul>
    </section>
  );
}
