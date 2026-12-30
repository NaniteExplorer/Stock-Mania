"use client";

import { RotateCcw } from "lucide-react";
import { useEffect } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";

export default function InvestmentAnalyticsError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error("Investment analytics failed to load", error);
  }, [error]);

  return (
    <Banner tone="error" role="alert" title={<h1>Investment analytics could not load</h1>}>
      <p>Your holdings and ledger are unchanged. Try again in a moment.</p>
      <Button type="button" variant="outline" className="mt-2" onClick={() => retry()}>
        <RotateCcw className="size-4" aria-hidden />
        Try again
      </Button>
    </Banner>
  );
}
