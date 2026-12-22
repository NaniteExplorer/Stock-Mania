import { Page, Panel } from "@/components/ui/page-shell";
import { Bone as Skeleton } from "@/ui/states/Skeleton";

/** Skeleton masthead, KPI strip, chart and one job (CC-5 states). */
export default function CareerLoading() {
  return <div role="status" aria-busy="true" aria-label="Loading career">
    <Page>
      <Skeleton />
      <Skeleton />
      <Panel title="Loading chart"><Skeleton /><Skeleton /><Skeleton /></Panel>
      <Panel title="Loading jobs"><Skeleton /><Skeleton /></Panel>
    </Page>
  </div>;
}
