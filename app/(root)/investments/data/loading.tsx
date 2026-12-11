import { WorkspaceSkeleton } from "@/ui/states/Skeleton";

/** Checking provider configuration, catalogue freshness and tracked instruments. */
export default function LoadingLiveData() {
  return <WorkspaceSkeleton label="Loading market-data readiness" layout="list" />;
}
