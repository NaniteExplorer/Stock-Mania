import { Skeleton } from "@/components/ui/skeleton";
import { Page as PageShell } from "@/components/ui/page-shell";

export default function DepositLoading() {
  return (
    <PageShell>
      <div role="status" aria-live="polite" className="space-y-4">
        <span className="sr-only">Loading deposit…</span>
        <Skeleton className="block h-4 w-32" />
        <Skeleton className="block h-12 w-64" />
        <Skeleton className="block h-24 w-full" />
        <Skeleton className="block h-64 w-full" />
      </div>
    </PageShell>
  );
}
