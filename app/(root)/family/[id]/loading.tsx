import { Page, Panel } from "@/components/ui/page-shell";
import { Bone as Skeleton } from "@/ui/states/Skeleton";

/** Skeleton header card and record rows (DESIGN §5 loading). */
export default function FamilyRecordLoading() {
  return <div role="status" aria-busy="true" aria-label="Loading family record">
    <Page>
      <Skeleton />
      <Skeleton />
      <Panel title="Loading records"><Skeleton /><Skeleton /><Skeleton /></Panel>
    </Page>
  </div>;
}
