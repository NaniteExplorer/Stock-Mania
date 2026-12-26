import { WorkspaceSkeleton } from "@/ui/states/Skeleton";

/** Loading a holding: lots, trades, prices and analytics. */
export default function LoadingHolding() {
  return <WorkspaceSkeleton label="Loading holding" />;
}
