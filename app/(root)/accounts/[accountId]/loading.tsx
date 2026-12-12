import styles from "@/ui/accounts/transaction-list.module.css";

/** Skeleton while the account page loads: two day headers and six rows. Static under reduced motion. */
export default function Loading() {
  return (
    <div className="grid gap-4 p-6" aria-busy="true" aria-label="Loading transactions">
      {[0, 1].map((day) => (
        <div key={day}>
          <div className={styles.dayHead}>
            <span className={`${styles.block} ${styles.w120}`} />
            <span className={`${styles.block} ${styles.w80}`} />
          </div>
          {[0, 1, 2].map((row) => (
            <div key={row} className={styles.skeletonRow}>
              <span className={`${styles.block} ${styles.avatar}`} />
              <span className="grid flex-1 gap-2">
                <span className={`${styles.block} ${styles.w40}`} />
                <span className={`${styles.block} ${styles.w60}`} />
              </span>
              <span className={`${styles.block} ${styles.w72}`} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
