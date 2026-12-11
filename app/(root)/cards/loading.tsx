import { Page, Panel } from "@/components/ui/page-shell";
import { Bone as Skeleton } from "@/ui/states/Skeleton";

/** Skeleton strip + one skeleton panel (DESIGN §9d states). */
export default function CardsLoading() {
  return <div role="status" aria-busy="true" aria-label="Loading cards">
    <Page>
      <Skeleton />
      <Skeleton />
      <Panel title="Loading cards"><Skeleton /><Skeleton /></Panel>
    </Page>
  </div>;
}
