import { Page, Panel } from "@/components/ui/page-shell";
import { Skeleton } from "@/components/ui/skeleton";

/** Skeleton while budgets loads (DESIGN §9e states). */
export default function BudgetsLoading() {
  return <div role="status" aria-busy="true" aria-label="Loading budgets">
    <Page>
      <Skeleton />
      <Panel title="Loading"><Skeleton /><Skeleton /><Skeleton /></Panel>
    </Page>
  </div>;
}
