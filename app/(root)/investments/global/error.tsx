"use client";

import { RotateCcw } from "lucide-react";
import { useEffect } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";

export default function GlobalHoldingsError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error("Global investments failed to load", error);
  }, [error]);

  return (
    <Banner tone="error" role="alert" title={<h1>Global investments are unavailable</h1>}>
      <p>Your trades are safe. Retry when the data service is reachable.</p>
      <Button type="button" variant="outline" className="mt-2" onClick={() => retry()}>
        <RotateCcw className="size-4" aria-hidden />
        Try again
      </Button>
    </Banner>
  );
}
