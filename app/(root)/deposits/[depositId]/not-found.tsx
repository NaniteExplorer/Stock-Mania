import Link from "next/link";
import { Banner } from "@/components/ui/banner";
import { Page as PageShell } from "@/components/ui/page-shell";

/** Unknown deposit, or one that is not yours: the same answer, so ids reveal nothing. */
export default function DepositNotFound() {
  return (
    <PageShell>
      <Banner title="Deposit not found">
        <p>It may have been deleted. <Link href="/deposits">Back to all deposits</Link>.</p>
      </Banner>
    </PageShell>
  );
}
