import { Page, Panel } from "@/components/ui/page-shell";
import { Bone as Skeleton } from "@/ui/states/Skeleton";

/** Skeleton header card and record rows (DESIGN §5 loading). */
export default function FamilyLoading() {
  return <div role="status" aria-busy="true" aria-label="Loading family records">
    <Page>
      <Skeleton />
      <Skeleton />
      <Panel title="Loading records"><Skeleton /><Skeleton /><Skeleton /></Panel>
    </Page>
  </div>;
}
