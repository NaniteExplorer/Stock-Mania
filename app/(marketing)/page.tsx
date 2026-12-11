import Link from "next/link";
import { getOptionalSession } from "@/infra/auth/session";
import s from "@/components/landing/landing.module.css";
import { QuotesProvider } from "@/components/landing/useQuotes";
import MarketTicker from "@/components/landing/MarketTicker";
import HeroNetWorth from "@/components/landing/HeroNetWorth";
import IndexCards from "@/components/landing/IndexCards";
import MarketBoard from "@/components/landing/MarketBoard";
import SectorHeatmap from "@/components/landing/SectorHeatmap";
import MarketsStatus from "@/components/landing/MarketsStatus";
import FeatureList from "@/components/landing/FeatureList";
import SecurityBlock from "@/components/landing/SecurityBlock";
import ClosingCta from "@/components/landing/ClosingCta";
import SymbolSearch from "@/components/landing/SymbolSearch";

/**
 * Public home. Section order per the approved mockup
 * (plan: _architecture/requirements/landing-cred-markets.md):
 * ticker → hero → live markets → features → security → closing CTA.
 * Prices come from GET /api/public/quotes via one shared client poll.
 */
const Landing = async () => {
  const session = await getOptionalSession();
  const isAuthed = Boolean(session?.user);
  const primaryHref = isAuthed ? "/dashboard" : "/sign-up";
  const primaryLabel = isAuthed ? "Open dashboard" : "Start for free";

  return (
    <QuotesProvider>
      <MarketTicker />

      <header className={s.hero}>
        <div className={`${s.w} ${s.hgrid}`}>
          <div>
            <MarketsStatus suffix="NSE · BSE · NASDAQ · Commodities" announce={false} />
            <h1 className={s.h1}>
              wealth, <em>quietly</em>
              <br />
              accounted for.
            </h1>
            <p className={s.lead}>
              Every account, holding and asset you own, reconciled into one net worth, with live Indian and US
              markets beside it.
            </p>
            <div className={s.cta}>
              <Link href={primaryHref} className={s.pop}>
                {primaryLabel} <span aria-hidden="true">→</span>
              </Link>
              <a href="#markets" className={s.ghost}>
                See live markets
              </a>
            </div>
            <dl className={s.proof}>
              <div>
                <dt>NSE · BSE</dt>
                <dd>Indian markets</dd>
              </div>
              <div>
                <dt>NASDAQ</dt>
                <dd>US markets</dd>
              </div>
              <div>
                <dt>Gold · Oil</dt>
                <dd>Commodities</dd>
              </div>
              <div>
                <dt>₹0</dt>
                <dd>No fees, no ads</dd>
              </div>
            </dl>
          </div>
          <HeroNetWorth />
        </div>
      </header>

      <section id="markets" className={s.section} aria-labelledby="markets-title">
        <div className={s.w}>
          <div className={s.sh}>
            <div>
              <div className={s.eb}>Live markets</div>
              <h2 id="markets-title" className={s.h2}>
                the market, <em>as it moves.</em>
              </h2>
            </div>
            <MarketsStatus />
          </div>
          <SymbolSearch label="Search any stock, index or ETF" />
          <IndexCards />
          <div className={s.board}>
            <MarketBoard />
            <SectorHeatmap />
          </div>
          <p className={s.src}>
            Prices refresh every minute and may be delayed. Commodities are world prices in US dollars; rupee figures
            for gold and silver are IBJA rates when available, otherwise converted at the dollar rate, and are not MCX
            prices. Informational only, not investment advice.
          </p>
        </div>
      </section>

      <FeatureList />
      <SecurityBlock />
      <ClosingCta isAuthed={isAuthed} />
    </QuotesProvider>
  );
};

export default Landing;
