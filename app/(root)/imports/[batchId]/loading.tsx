import { Page, Panel } from "@/components/ui/page-shell";
import { Skeleton } from "@/components/ui/skeleton";

/** Skeleton while this import loads (DESIGN §9e states). */
export default function ImportBatchLoading() {
  return <div role="status" aria-busy="true" aria-label="Loading this import">
    <Page>
      <Skeleton />
      <Panel title="Loading"><Skeleton /><Skeleton /><Skeleton /></Panel>
    </Page>
  </div>;
}
