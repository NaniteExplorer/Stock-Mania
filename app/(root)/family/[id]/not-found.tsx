import Link from "next/link";
import { Page } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import styles from "../family.module.css";

export default function FamilyRecordNotFound() {
  return <Page>
    <Banner title="That family record was not found">
      <p><Link href="/family" className={styles.link}>Back to Family</Link></p>
    </Banner>
  </Page>;
}
