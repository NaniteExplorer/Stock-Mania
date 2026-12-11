import { Page, Panel } from "@/components/ui/page-shell";
import { Skeleton } from "@/components/ui/skeleton";

/** Skeleton strip + one skeleton panel (DESIGN §9d states). */
export default function LoansLoading() {
  return <div role="status" aria-busy="true" aria-label="Loading loans">
    <Page>
      <Skeleton />
      <Skeleton />
      <Panel title="Loading loans"><Skeleton /><Skeleton /></Panel>
    </Page>
  </div>;
}
