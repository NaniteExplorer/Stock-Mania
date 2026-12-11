import { Page, Panel } from "@/components/ui/page-shell";
import { Bone as Skeleton } from "@/ui/states/Skeleton";

/** Skeleton while transactions loads (DESIGN §9e states). */
export default function TransactionsLoading() {
  return <div role="status" aria-busy="true" aria-label="Loading transactions">
    <Page>
      <Skeleton />
      <Panel title="Loading"><Skeleton /><Skeleton /><Skeleton /></Panel>
    </Page>
  </div>;
}
