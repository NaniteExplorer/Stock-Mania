import { Page, Panel } from "@/components/ui/page-shell";
import { Bone as Skeleton } from "@/ui/states/Skeleton";

/** Skeleton header, chart and cycle cards (DESIGN §5 loading). */
export default function CycleLoading() {
  return <div role="status" aria-busy="true" aria-label="Loading salary cycle">
    <Page>
      <Skeleton />
      <Panel title="Loading cycle"><Skeleton /><Skeleton /><Skeleton /></Panel>
    </Page>
  </div>;
}
