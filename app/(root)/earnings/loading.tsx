import { Page, Panel } from "@/components/ui/page-shell";
import { Bone as Skeleton } from "@/ui/states/Skeleton";

/** Skeleton KPI strip, chart and timeline while both records load. */
export default function EarningsLoading() {
  return <div role="status" aria-busy="true" aria-label="Loading earnings">
    <Page>
      <Skeleton />
      <Skeleton />
      <Panel title="Loading promised vs received"><Skeleton /><Skeleton /></Panel>
      <Panel title="Loading timeline"><Skeleton /></Panel>
    </Page>
  </div>;
}
