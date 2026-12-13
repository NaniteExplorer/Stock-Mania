import { growthPriceSeries, type GrowthPrice } from "../app/(root)/investments/[instrumentId]/holding-growth-model";
import { check, done, section } from "./harness";

const pt = (on: string, c: number): GrowthPrice => ({ on, closeMinor: c });
const asked: string[] = [];
const quotes = (nav: GrowthPrice[], close: GrowthPrice[]) => async (t: "NAV" | "CLOSE") => { asked.push(t); return t === "NAV" ? nav : close; };

section("bars win when present");
check("bars returned", (await growthPriceSeries([pt("2026-01-01", 1)], true, quotes([pt("2026-01-02", 2)], []))).length, 1);

section("fund: NAV first, sorted oldest first");
asked.length = 0;
const nav = await growthPriceSeries([], true, quotes([pt("2026-02-01", 2), pt("2026-01-01", 1)], [pt("2026-03-01", 9)]));
check("uses NAV", nav.map((p) => p.closeMinor).join(), "1,2");
check("asked NAV only", asked.join(), "NAV");

section("fund without NAV falls back to CLOSE; metal uses CLOSE only");
asked.length = 0;
check("fund close fallback", (await growthPriceSeries([], true, quotes([], [pt("2026-03-01", 9)])))[0].closeMinor, 9);
check("asked NAV then CLOSE", asked.join(), "NAV,CLOSE");
asked.length = 0;
await growthPriceSeries([], false, quotes([pt("2026-01-01", 1)], [pt("2026-03-01", 9)]));
check("metal asks CLOSE only", asked.join(), "CLOSE");
check("nothing stored → empty", (await growthPriceSeries([], false, quotes([], []))).length, 0);
done();
