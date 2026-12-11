import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { normaliseSymbol } from "@/app/public-market.usecases";
import SymbolExplorer from "@/components/landing/SymbolExplorer";

/**
 * Public symbol detail (plan: _architecture/requirements/public-stock-explorer.md).
 * Public scope: this page reads no session and no user data. The symbol is
 * untrusted: anything outside the allow-list is a 404 before any fetch.
 * Prices load client-side from GET /api/public/market/[symbol].
 */
type Props = { params: Promise<{ symbol: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const symbol = normaliseSymbol((await params).symbol);
  return {
    title: symbol ? `${symbol} — price and chart` : "Symbol not found",
    description: symbol ? `Live price, key statistics and chart for ${symbol}. Informational only.` : undefined,
  };
}

export default async function MarketSymbolPage({ params }: Props) {
  const symbol = normaliseSymbol((await params).symbol);
  if (symbol === null) notFound();
  return <SymbolExplorer key={symbol} symbol={symbol} />;
}
