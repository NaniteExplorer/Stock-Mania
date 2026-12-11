import Link from "next/link";
import { Masthead, Page, Panel } from "@/components/ui/page-shell";

/**
 * SHELL-001: rendered inside the app shell (sidebar, header, mobile nav) when a
 * page under `(root)` calls `notFound()` — e.g. an unknown account or holding id.
 */
export default function NotFound() {
  return (
    <Page>
      <Masthead title="Page not found" subtitle="This page does not exist, or the record it points to has been removed." />
      <Panel title="Where to next">
        <p>
          <Link href="/dashboard" className="font-semibold text-brand-400 underline underline-offset-4">
            Back to Net Worth
          </Link>
        </p>
      </Panel>
    </Page>
  );
}
