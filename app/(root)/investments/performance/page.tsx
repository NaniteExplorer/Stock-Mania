import { redirect } from "next/navigation";

/** Performance now lives in the analytics workspace (investments-v3 T-analytics). */
export default function InvestmentPerformancePage() {
  redirect("/investments/analysis#perf");
}
