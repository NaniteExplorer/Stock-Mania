import { Page, Panel } from "@/components/ui/page-shell";
import { Skeleton } from "@/components/ui/skeleton";

/** Skeleton while imports loads (DESIGN §9e states). */
export default function ImportsLoading() {
  return <div role="status" aria-busy="true" aria-label="Loading imports">
    <Page>
      <Skeleton />
      <Panel title="Loading"><Skeleton /><Skeleton /><Skeleton /></Panel>
    </Page>
  </div>;
}
