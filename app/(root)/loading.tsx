import { WorkspaceSkeleton } from "@/ui/states/Skeleton";

/** CRED skeleton while any (root) page without its own loading screen streams in. */
export default function WorkspaceLoading() {
  return <WorkspaceSkeleton label="Loading financial workspace" />;
}
