"use client";

import { RotateCcw } from "lucide-react";
import { Banner } from "../../../../components/ui/banner";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";

export default function LiveDataError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error("Live Data Center failed to load", error);
  }, [error]);

  return (
    <Banner tone="error" role="alert" title={<h1>Live data status is unavailable</h1>}>
      <p>Stored holdings remain available. Retry the readiness check when the data service is reachable.</p>
      <Button type="button" variant="outline" className="mt-2" onClick={() => retry()}>
        <RotateCcw className="size-4" aria-hidden />
        Try again
      </Button>
    </Banner>
  );
}
