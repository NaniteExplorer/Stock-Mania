import styles from "@/ui/investments/compare/compare.module.css";

export default function CompareLoading() {
  return (
    <div className={styles.root} aria-busy="true" aria-live="polite">
      <span className={styles.srOnly}>Loading comparison…</span>
      <div className={`${styles.bone} ${styles.boneHead}`} />
      <div className={`${styles.bone} ${styles.boneStrip}`} />
      <div className={`${styles.bone} ${styles.boneChart}`} />
      <div className={`${styles.bone} ${styles.boneTable}`} />
    </div>
  );
}
