/**
 * Landing quote formatters (components/landing/quotes.ts): "unavailable" never 0,
 * en-IN grouping for ₹, IST times, ▲/▼ text, commodity ₹ labels.
 */
import { check, checkDeep, done, section } from "./harness";
import {
  asOfLabel,
  commodityInrLine,
  formatChange,
  formatIstTime,
  formatPrice,
  heatAlpha,
  pickIndices,
  type CommodityQuote,
} from "../components/landing/quotes";

section("prices");
check("INR uses Indian grouping", formatPrice(24108500, "INR"), "₹2,41,08,500.00");
check("USD uses western grouping", formatPrice(3742.9, "USD"), "$3,742.90");
check("null is unavailable, never 0", formatPrice(null, "INR"), "unavailable");
check("NaN is unavailable", formatPrice(Number.NaN, "USD"), "unavailable");

section("change");
check("gain carries ▲", formatChange(0.624), "▲ 0.62%");
check("loss carries ▼", formatChange(-0.34), "▼ 0.34%");
check("flat has no arrow", formatChange(0), "0.00%");
check("missing change", formatChange(null), "unavailable");

section("time");
check("UTC → IST", formatIstTime("2026-12-12T08:35:00Z"), "14:05 IST");
check("as-of label", asOfLabel("2026-12-12T08:35:00Z"), "as of 14:05 IST");
check("missing time", asOfLabel(null), "time unavailable");

section("commodities");
const base: CommodityQuote = {
  code: "GOLD", name: "Gold", price: 3742.9, changePct: 0.5, currency: "USD", source: "Yahoo",
  asOf: null, stale: false, unit: "USD/oz", inr: 111234, inrUnit: "10g", inrBasis: "IBJA",
};
check("IBJA label", commodityInrLine(base), "≈ ₹1,11,234.00 /10g · IBJA");
check("converted label", commodityInrLine({ ...base, inrBasis: "converted", inrUnit: "kg" }), "≈ ₹1,11,234.00 /kg · converted, not MCX");
check("no ₹ line without inr", commodityInrLine({ ...base, inr: null }), null);

section("indices + heat");
checkDeep("missing indices are marked", pickIndices([]).map((q) => "missing" in q), [true, true, true, true]);
check("heat floor", heatAlpha(0), 0.08);
check("heat cap", Number(heatAlpha(5).toFixed(2)), 0.63);
check("heat missing", heatAlpha(null), 0);
done();
