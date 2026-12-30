/**
 * Investments Overview screen (Main / Tablet / MobileOverview boards). Presentational only:
 * every figure arrives formatted from InvestmentOverviewPresenter.
 */
import Link from "next/link";
import { PlusCircle } from "lucide-react";
import { InstitutionMark } from "@/ui/provider-picker";
import { findFinancialProvider } from "@/ui/providers";
import type { OverviewFigure } from "./investment-overview-figure-formatter";
import type { OverviewInsights, OverviewMirrorPanel, OverviewScorePanel, OverviewSignal } from "./investment-overview-insight-presenter";
import { InvestmentMirrorChart } from "./investment-overview-mirror-chart";
import type {
  InvestmentOverviewModel,
  OverviewDomainCard,
  OverviewPlatformReturnRow,
} from "./investment-overview-presenter";
import s from "./investment-overview.module.css";

const HUES = [s.hue0, s.hue1, s.hue2, s.hue3, s.hue4] as const;

/** A figure, or "Unavailable" with its reason for hover and screen readers. */
export function OverviewFigureText({ figure, className }: { figure: OverviewFigure; className?: string }) {
  if (figure.unavailable) {
    return (
      <span className={`${s.unavailable} ${className ?? ""}`} title={figure.unavailable}>
        {figure.text}
        <span className={s.srOnly}>: {figure.unavailable}</span>
      </span>
    );
  }
  if (figure.exact) {
    return (
      <span className={`${s.num} ${s[figure.tone]} ${className ?? ""}`} title={figure.exact}>
        <span aria-hidden>{figure.text}</span>
        <span className={s.srOnly}>{figure.exact}</span>
      </span>
    );
  }
  return <span className={`${s.num} ${s[figure.tone]} ${className ?? ""}`}>{figure.text}</span>;
}

/** Real provider logo when the name resolves, a monogram tile otherwise. */
export function PlatformLogo({ name, small = false }: { name: string; small?: boolean }) {
  const size = small ? 16 : 18;
  return (
    <span className={`${s.tile} ${small ? s.tileSmall : ""}`} aria-hidden>
      {findFinancialProvider(name) ? <InstitutionMark institution={name} size={size} /> : <span className={s.monogram}>{name.slice(0, 1).toUpperCase()}</span>}
    </span>
  );
}

export function AddInvestmentLink() {
  return (
    <Link href="/investments/new" className={s.cta}>
      <PlusCircle size={16} aria-hidden />
      Add investment
    </Link>
  );
}

export function InvestmentOverviewShell({ children, meta }: { children: React.ReactNode; meta?: string }) {
  return (
    <div className={s.root}>
      <header className={s.topbar}>
        <h1 className={s.title}>Investments</h1>
        {meta && <span className={s.topMeta}>{meta}</span>}
        <span className={s.topSpacer} />
        <AddInvestmentLink />
      </header>
      {children}
    </div>
  );
}

export function InvestmentOverviewState({ title, body }: { title: string; body: string }) {
  return (
    <section className={s.state} aria-live="polite">
      <h2 className={s.stateTitle}>{title}</h2>
      <p className={s.stateBody}>{body}</p>
    </section>
  );
}

export function InvestmentOverviewView({ model }: { model: InvestmentOverviewModel }) {
  return (
    <InvestmentOverviewShell meta={`Valued as of ${model.asOf}`}>
      <Hero model={model} />
      {model.dataQuality.length > 0 && (
        <ul className={s.notes} aria-label="Data quality">
          {model.dataQuality.map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}
      <Domains domains={model.domains} />
      <div className={s.split}>
        <PlatformReturns model={model} />
        <PastHoldings model={model} />
      </div>
      <div className={s.splitInsight}>
        <MirrorPanel mirror={model.insights.mirror} />
        <ScoreBreakdownPanel score={model.insights.scoreBreakdown} />
      </div>
      <SignalsPanel signals={model.insights.signals} />
      <nav className={s.moreViews} aria-label="More investment views">
        <span>More views:</span>
        <Link href="/investments/holdings">All holdings</Link>
        <Link href="/investments/activity">Activity</Link>
        <Link href="/investments/analysis">Analytics</Link>
        <Link href="/investments/compare">Compare</Link>
        <Link href="/investments/history">Realised gains</Link>
        <Link href="/investments/new">Add investment</Link>
      </nav>
    </InvestmentOverviewShell>
  );
}

const TONES = { gain: s.toneGain, accent: s.toneAccent, warn: s.toneWarn, loss: s.toneLoss } as const;

function MirrorPanel({ mirror }: { mirror: OverviewMirrorPanel }) {
  return (
    <section id="mirror" className={`${s.panel} ${s.padded}`} aria-labelledby="overview-mirror">
      <div className={s.mirrorHead}>
        <div>
          <h2 id="overview-mirror" className={s.eyebrow}>You vs the Nifty mirror</h2>
          <p className={s.panelLead}>Every rupee you put in, also put in Nifty 50 on the same day</p>
        </div>
        {mirror.ok && <span className={s.srOnly}>Range buttons below the heading change the window.</span>}
      </div>
      {mirror.ok ? (
        <>
          <InvestmentMirrorChart points={mirror.points} you={mirror.you} label={`You ${mirror.youText}, Nifty mirror ${mirror.mirrorText}, invested ${mirror.investedText}. ${mirror.alphaText}.`} />
          <div className={s.mirrorLegend}>
            <span><b className={s.accent}>━</b> You {mirror.youText}</span>
            <span><b className={s.mirrorKey}>┅</b> Mirror {mirror.mirrorText}</span>
            <span><b className={s.t5}>━</b> Invested {mirror.investedText}</span>
            <span className={`${s.mirrorAlpha} ${s[mirror.alphaTone]}`}>{mirror.alphaText}</span>
          </div>
          <p className={s.mirrorNote}>Your own value is stored for today only, so it is the end marker; the mirror and net invested are month-end points.{mirror.note ? ` ${mirror.note}` : ""}</p>
        </>
      ) : (
        <p className={s.inlineReason}>{mirror.reason}</p>
      )}
    </section>
  );
}

function ScoreBreakdownPanel({ score }: { score: OverviewScorePanel }) {
  const circumference = 2 * Math.PI * 56;
  return (
    <section id="score" className={`${s.panel} ${s.padded} ${s.scorePanel}`} aria-labelledby="overview-score">
      <div className={s.scoreHead}>
        <Link id="overview-score" href="/investments/analysis#health" className={s.eyebrow}>Score breakdown · evidence →</Link>
        {score.ok && <span className={`${s.tag} ${s.toneAccent}`}>{score.gradeText}</span>}
      </div>
      {score.ok ? (
        <>
          <svg viewBox="0 0 132 132" width="132" height="132" role="img" aria-label={`Score ${score.totalText} of 900`}>
            <circle cx="66" cy="66" r="56" fill="none" className={s.ringTrack} strokeWidth="10" />
            <circle cx="66" cy="66" r="56" fill="none" className={s.ringFill} strokeWidth="10" strokeDasharray={`${(score.ratio * circumference).toFixed(1)} ${circumference.toFixed(1)}`} transform="rotate(-90 66 66)" />
            <text x="66" y="70" textAnchor="middle" fontFamily="Fraunces, Georgia, serif" fontSize="30" fill="rgba(255,255,255,.9)">{score.totalText}</text>
            <text x="66" y="88" textAnchor="middle" fontSize="9" letterSpacing="1.5" fill="rgba(255,255,255,.5)">OF 900</text>
          </svg>
          <ul className={s.scoreRows}>
            {score.rows.map((row) => (
              <li key={row.id} title={row.reason ?? undefined}>
                <div className={s.scoreRowHead}><span className={s.t7}>{row.label}</span><span className={row.counted ? `${s.t9} ${s.num}` : s.t5}>{row.scoreText}</span></div>
                <div className={s.scoreTrack}><div className={s.scoreFill} style={{ width: `${row.widthPct}%` }} /></div>
              </li>
            ))}
          </ul>
          <p className={s.scoreNote}>{score.note}</p>
        </>
      ) : (
        <p className={`${s.inlineReason} ${s.fullRow}`}>{score.reason}</p>
      )}
    </section>
  );
}

function SignalsPanel({ signals }: { signals: readonly OverviewSignal[] }) {
  return (
    <section aria-labelledby="overview-signals">
      <div className={s.sectionHead}>
        <h2 id="overview-signals" className={s.h2}>Signals</h2>
        <span className={s.sectionHint}>Worth acting on this month</span>
      </div>
      <div className={s.signals}>
        {signals.map((signal) => (
          <article key={signal.key} className={s.signal}>
            <span className={`${s.tag} ${TONES[signal.tone]}`}>{signal.tag}</span>
            <span className={`${s.serif} ${s.num} ${s.signalValue}`}>{signal.value}</span>
            <span className={s.signalDetail}>{signal.detail}</span>
            <Link href={signal.href} className={s.signalAction}>{signal.action} →</Link>
          </article>
        ))}
      </div>
    </section>
  );
}

function QuickList({ insights }: { insights: OverviewInsights }) {
  return (
    <ul className={s.quick} aria-label="Score, alpha and real return">
      {insights.quick.map((item) => (
        <li key={item.key}>
          <Link href={item.href} className={s.quickItem}>
            <span>
              <span className={s.eyebrow}>{item.label}</span>
              <span className={s.quickText}>{item.hint}</span>
            </span>
            {item.figure.unavailable ? (
              <span className={s.quickReason}>{item.figure.unavailable}</span>
            ) : (
              <span className={`${s.serif} ${s.num} ${item.key === "score" ? s.quickScore : s.quickFigureBig} ${s[item.figure.tone]}`} title={item.figure.exact ?? undefined}>
                {item.figure.text}{item.suffix && <span className={s.quickSuffix}>{item.suffix}</span>}
              </span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Hero({ model }: { model: InvestmentOverviewModel }) {
  return (
    <section className={s.hero} aria-labelledby="overview-hero">
      <div className={s.heroMain}>
        <span id="overview-hero" className={s.eyebrow}>{model.scope}</span>
        <p className={s.heroValue}>
          {model.hero.whole ? (
            <span className={s.num}>{model.hero.whole}{model.hero.fraction && <span className={s.fraction}>{model.hero.fraction}</span>}</span>
          ) : (
            <OverviewFigureText figure={model.hero.figure} />
          )}
        </p>
        <p className={s.heroNote}>
          <span className={s.eyebrow}>{model.today.label}</span>{" "}
          <OverviewFigureText figure={model.today.figure} />
          {" · "}{model.heroNote}
        </p>
        <ul className={s.strip} aria-label="Total returns build-up">
          {model.strip.map((item) => (
            <li key={item.key} className={item.key === "total" ? s.stripTotal : undefined}>
              <span className={`${s.eyebrow} ${item.key === "total" ? s.accent : ""}`}>{item.label}</span>
              <OverviewFigureText figure={item.figure} className={s.stripValue} />
              <span className={s.stripNote} title={item.key === "total" ? "Open lots: annualised on units still held. All-time: every buy, sell and linked dividend." : undefined}>{item.note}</span>
            </li>
          ))}
        </ul>
        {model.composition.length > 0 && (
          <div>
            <div className={s.compBar} role="img" aria-label={`Allocation: ${model.composition.map((slice) => `${slice.label} ${slice.weight.text}`).join(", ")}`}>
              {model.composition.map((slice) => (
                <span key={slice.group} className={HUES[slice.hue]} style={{ flexGrow: slice.weightRatio, flexBasis: 0 }} />
              ))}
            </div>
            <ul className={`${s.keys} ${s.keysSpaced}`}>
              {model.composition.map((slice) => (
                <li key={slice.group}>
                  <span className={`${s.key} ${HUES[slice.hue]}`} aria-hidden />
                  <span className={s.t7}>{slice.label}</span>
                  <OverviewFigureText figure={slice.weight} className={s.t7} />
                  <OverviewFigureText figure={slice.value} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <QuickList insights={model.insights} />
    </section>
  );
}

function Domains({ domains }: { domains: readonly OverviewDomainCard[] }) {
  return (
    <section aria-labelledby="overview-domains">
      <div className={s.sectionHead}>
        <h2 id="overview-domains" className={s.h2}>Domains</h2>
        <span className={s.sectionHint}>Pick a domain, then a platform inside it</span>
        <span className={s.sectionActions}>
          <Link href="/investments/analysis" className={s.ghost}>Analytics</Link>
          <Link href="/investments/compare" className={s.ghost}>Compare</Link>
        </span>
      </div>
      <div className={s.domains}>
        {domains.map((domain) => (
          <article key={domain.group} className={s.domain}>
            <div className={s.domainTop}>
              <span className={`${s.domainSwatch} ${HUES[domain.hue]}`} aria-hidden />
              <Link href={domain.href} className={s.domainName}>{domain.label}</Link>
              <span className={s.sectionHint}>{domain.holdings} holding{domain.holdings === 1 ? "" : "s"}</span>
            </div>
            <div className={s.domainValue}>
              <OverviewFigureText figure={domain.value} className={s.serif} />
              <OverviewFigureText figure={domain.totalReturn} />
            </div>
            <div className={s.domainStats}>
              <span>Weight<b><OverviewFigureText figure={domain.weight} /></b></span>
              <span>Total returns<b><OverviewFigureText figure={domain.totalReturn} /></b></span>
              <span title="Total returns ÷ lifetime cost-in">Return rate<b><OverviewFigureText figure={domain.totalReturnRate} /></b></span>
            </div>
            <nav className={s.domainPlatforms} aria-label={`${domain.label} platforms`}>
              {domain.platforms.map((platform) => (
                <Link key={platform.id} href={platform.href} className={s.platformChip}>
                  <PlatformLogo name={platform.name} small />
                  {platform.name}
                </Link>
              ))}
              <span className={s.arrow} aria-hidden>→</span>
            </nav>
          </article>
        ))}
      </div>
    </section>
  );
}

const COLUMNS = ["Current", "Unrealised", "Realised (net of charges)", "Income", "Total returns", "XIRR · all-time incl. dividends"] as const;
const COLUMN_TIPS: Partial<Record<(typeof COLUMNS)[number], string>> = {
  "Realised (net of charges)": "Lifetime FIFO gain on sold units after STT and every charge. Not the taxable realised figure.",
  "XIRR · all-time incl. dividends": "Annualised return on every buy, sell and linked dividend, plus today's held value.",
};

function ReturnCells({ row, accentTotal = false }: { row: OverviewPlatformReturnRow; accentTotal?: boolean }) {
  const cells = [row.current, row.unrealised, row.realised, row.income, row.total, row.xirr];
  return cells.map((figure, index) => (
    <td key={COLUMNS[index]} data-label={COLUMNS[index]}>
      <OverviewFigureText figure={figure} className={accentTotal && index === 4 ? s.accent : undefined} />
    </td>
  ));
}

function PlatformReturns({ model }: { model: InvestmentOverviewModel }) {
  const { rows, totals } = model.platformReturns;
  return (
    <section className={s.panel} aria-labelledby="overview-who-earned">
      <div className={s.panelHead}>
        <div>
          <h2 id="overview-who-earned" className={s.eyebrow}>Who earned you what</h2>
          <p className={s.panelLead}>Returns by platform — held, sold and paid out</p>
        </div>
        <span className={s.sectionHint}>Sorted by total</span>
      </div>
      <table className={s.returnsTable}>
        <caption className={s.srOnly}>Returns by platform: current value, unrealised, realised, income, total returns and XIRR</caption>
        <thead>
          <tr>
            <th scope="col">Platform</th>
            {COLUMNS.map((column) => <th key={column} scope="col" title={COLUMN_TIPS[column]}>{column}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>
                <span className={s.platformCell}>
                  <PlatformLogo name={row.name} />
                  <span>
                    <Link href={row.href} className={s.platformName}>{row.name}</Link>
                    <span className={s.platformDomains}>{row.domains}</span>
                  </span>
                </span>
              </td>
              <ReturnCells row={row} />
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td><span className={s.t9}>{totals.name}</span> <span className={s.platformDomains}>{totals.domains}</span></td>
            <ReturnCells row={totals} accentTotal />
          </tr>
        </tfoot>
      </table>
    </section>
  );
}

function PastHoldings({ model }: { model: InvestmentOverviewModel }) {
  return (
    <section className={s.panel} aria-labelledby="overview-past">
      <div className={s.panelHead}>
        <div>
          <h2 id="overview-past" className={s.eyebrow}>Past holdings · fully sold</h2>
          <p className={s.panelLead}>Not in your worth. Kept for the record.</p>
        </div>
      </div>
      {model.pastHoldings.length === 0 ? (
        <p className={s.empty}>Nothing fully sold yet.</p>
      ) : (
        <ul className={s.pastList}>
          {model.pastHoldings.map((past) => (
            <li key={past.instrumentId}>
              <span className={s.platformCell}>
                <PlatformLogo name={past.platformName} small />
                <span>
                  <Link href={past.href} className={s.pastName}>{past.label}</Link>
                  <span className={s.pastDetail}>{past.platformName} · {past.detail}</span>
                </span>
              </span>
              <span className={s.pastFigure}>
                <OverviewFigureText figure={past.totalReturn} />
                <span title="Annualised return on every buy, sell and linked dividend of this holding.">XIRR · all-time incl. dividends <OverviewFigureText figure={past.xirr} /></span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className={s.pastFoot}>
        <span className={s.t7}>Not in worth · <OverviewFigureText figure={model.pastHoldingsWorth} /></span>
      </div>
    </section>
  );
}
