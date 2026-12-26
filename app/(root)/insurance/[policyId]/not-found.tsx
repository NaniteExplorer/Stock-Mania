import Link from "next/link";
import { Page, Masthead } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";

export default function PolicyNotFound() {
  return <Page>
    <Masthead title="Policy not found" />
    <Banner title="This policy does not exist or was deleted."><Button asChild variant="outline"><Link href="/insurance">Back to insurance</Link></Button></Banner>
  </Page>;
}
