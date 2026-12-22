import { Page, Panel } from "@/components/ui/page-shell";
import { Bone as Skeleton } from "@/ui/states/Skeleton";

/** Skeleton masthead, KPI strip and one panel (DESIGN §5 loading). */
export default function JournalLoading() {
  return <div role="status" aria-busy="true" aria-label="Loading money journal">
    <Page>
      <Skeleton />
      <Skeleton />
      <Panel title="Loading journal"><Skeleton /><Skeleton /><Skeleton /></Panel>
    </Page>
  </div>;
}
