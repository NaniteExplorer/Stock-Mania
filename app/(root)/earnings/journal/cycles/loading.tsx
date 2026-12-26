import { Page, Panel } from "@/components/ui/page-shell";
import { Bone as Skeleton } from "@/ui/states/Skeleton";

/** Skeleton header, chart and cycle cards (DESIGN §5 loading). */
export default function CyclesLoading() {
  return <div role="status" aria-busy="true" aria-label="Loading salary cycles">
    <Page>
      <Skeleton />
      <Panel title="Loading cycles"><Skeleton /><Skeleton /><Skeleton /></Panel>
    </Page>
  </div>;
}
