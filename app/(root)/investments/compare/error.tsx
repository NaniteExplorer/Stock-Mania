"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import styles from "@/ui/investments/compare/compare.module.css";

export default function CompareError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error("Compare failed to load", error);
  }, [error]);

  return (
    <div className={styles.root} role="alert">
      <div>
        <p className={styles.eyebrow}>Compare</p>
        <h1 className={styles.title}>The comparison could not be built</h1>
        <p className={styles.lead}>Your holdings are unchanged. Nothing was written; try again in a moment.</p>
      </div>
      <div>
        <Button type="button" variant="outline" onClick={() => retry()}>Try again</Button>
      </div>
    </div>
  );
}
