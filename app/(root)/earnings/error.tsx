"use client";

import { Page } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";

/** Names the failed read and offers Retry; the tab bar above stays usable, and nothing was changed. */
export default function EarningsError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <Page>
    <Banner tone="error" title="Your earnings could not be read">
      <p>Nothing was changed. Retry to read your career and journal records again.{error.digest ? ` Reference ${error.digest}.` : ""}</p>
      <Button type="button" variant="outline" onClick={() => retry()}>Retry</Button>
    </Banner>
  </Page>;
}
