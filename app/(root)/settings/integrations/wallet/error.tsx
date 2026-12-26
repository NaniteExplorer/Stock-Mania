"use client";

import { useEffect } from "react";
import { Page, Masthead } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";

/** Names the failed read and offers Retry. Writes never reach here: each action reports its own failure. */
export default function WalletIntegrationError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => { console.error("Wallet sync settings read failed", error); }, [error]);
  return <Page>
    <Masthead title="Wallet sync" />
    <Banner tone="error" title="Wallet sync settings could not be loaded" role="alert">
      <p>Nothing was changed. Retry to read them again.{error.digest ? ` Reference ${error.digest}.` : ""}</p>
      <Button variant="outline" onClick={() => retry()}>Retry</Button>
    </Banner>
  </Page>;
}
