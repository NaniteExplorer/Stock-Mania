"use client";

import { Button } from "../../../../components/ui/button";
import { InsuranceReadError } from "../insurance-screen";

/** Unexpected failures on the policy page; expected read failures are named by the page itself. */
export default function PolicyError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <InsuranceReadError failed="This policy" retry={<Button type="button" variant="outline" onClick={() => retry()}>Retry</Button>} />;
}
