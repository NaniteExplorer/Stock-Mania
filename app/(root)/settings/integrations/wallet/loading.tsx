import { Page } from "@/components/ui/page-shell";
import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return <Page>
    <div role="status" aria-busy="true" aria-label="Loading Wallet sync" className="flex flex-col gap-4">
      <Skeleton className="h-10 w-1/3" />
      <Skeleton className="h-28 w-full" />
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-12 w-full" />
    </div>
  </Page>;
}
