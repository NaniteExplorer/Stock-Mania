"use client";

import Link from "next/link";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";

/** Unexpected failure reading one deposit; nothing was changed. */
export default function DepositError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <Banner tone="error" title="This deposit could not be loaded">
      <p>Nothing was changed. <Link href="/deposits">Back to all deposits</Link></p>
      <Button type="button" variant="outline" size="sm" onClick={() => retry()}>Retry</Button>
    </Banner>
  );
}
