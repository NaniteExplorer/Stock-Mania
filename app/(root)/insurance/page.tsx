import Link from "next/link";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Button } from "@/components/ui/button";
import { InsuranceReadError, InsuranceScreen } from "./insurance-screen";
import { loadInsurance } from "./load-insurance";

export const metadata: Metadata = { title: "Insurance" };

/** Orchestration only: owner-scoped reads, one pure view model, one screen. Each policy opens on its own page. */
export default async function Page() {
  await connection();
  const load = await loadInsurance();
  if (!load.ok) return <InsuranceReadError failed={load.failed} retry={<Button asChild variant="outline"><Link href="/insurance">Retry</Link></Button>} />;
  return <InsuranceScreen view={load.view} />;
}
