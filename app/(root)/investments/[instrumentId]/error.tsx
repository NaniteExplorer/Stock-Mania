"use client";

import { RotateCcw } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";
import { Banner } from "../../../../components/ui/banner";
import { Button } from "@/components/ui/button";

export default function HoldingError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error("Holding page failed to load", error);
  }, [error]);

  return (
    <Banner tone="error" role="alert" title={<h1>This holding could not be loaded</h1>}>
      <p>Your records are unchanged. Try again, or go back to your investments.</p>
      <div className="mt-2 flex flex-wrap gap-3">
        <Button type="button" variant="outline" onClick={() => retry()}>
          <RotateCcw className="size-4" aria-hidden />
          Try again
        </Button>
        <Button asChild variant="ghost">
          <Link href="/investments">All investments</Link>
        </Button>
      </div>
    </Banner>
  );
}
