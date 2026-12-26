import Link from "next/link";
import { Page } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";

/** No cycle starts on that date in your journal. */
export default function CycleNotFound() {
  return <Page>
    <Banner title="No salary cycle starts on that date">
      <p>Cycles are worked out from your salary entries, so the link may be out of date.</p>
      <Link href="/earnings/journal/cycles">See all cycles</Link>
    </Banner>
  </Page>;
}
