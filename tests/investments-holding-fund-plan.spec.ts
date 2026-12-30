/** investments-v3 P-B — fund plan/option reading from AMFI scheme names. */
import { FundPlanReader } from "@/ui/investments/holding/fund-plan-reader";
import { check, done, section } from "./harness";

const reader = new FundPlanReader();

section("option comes only from explicit markers");
check("dividend yield name is not IDCW", reader.read("ICICI Prudential Dividend Yield Equity Fund - Direct Plan"), { direct: true, growth: null });
check("dividend yield with growth", reader.read("ICICI Prudential Dividend Yield Equity Fund - Direct Plan - Growth"), { direct: true, growth: true });
check("explicit IDCW", reader.read("HDFC Flexi Cap Fund - Regular Plan - IDCW"), { direct: false, growth: false });
check("dividend payout", reader.read("SBI Bluechip Fund - Regular Plan - Dividend Payout"), { direct: false, growth: false });
check("dividend suffix", reader.read("Axis Midcap Fund - Direct Plan - Dividend"), { direct: true, growth: false });
check("explicit growth", reader.read("Parag Parikh Flexi Cap Fund - Direct Plan - Growth"), { direct: true, growth: true });
check("growth option", reader.read("Kotak Equity Opportunities Fund Regular Growth Option"), { direct: false, growth: true });
check("growth in name only", reader.read("Axis Growth Opportunities Fund - Direct Plan"), { direct: true, growth: null });
check("nothing", reader.read("Some Fund"), null);

done();
