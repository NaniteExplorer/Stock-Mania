import styles from "@/ui/accounts/analytics.module.css";

/** 90-day balance line for a list row. Plain SVG, no client code. */
export function Sparkline({ values, label }: { values: readonly string[]; label: string }) {
  if (values.length < 2) return <span className={styles.sparkEmpty} aria-hidden />;
  const nums = values.map(Number);
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  const points = nums.map((v, i) => `${((i / (nums.length - 1)) * 100).toFixed(2)},${(22 - ((v - min) / span) * 20).toFixed(2)}`).join(" ");
  const down = nums[nums.length - 1] < nums[0];
  return (
    <svg className={styles.spark} viewBox="0 0 100 24" preserveAspectRatio="none" role="img" aria-label={label}>
      <polyline points={points} className={down ? styles.sparkDown : styles.sparkUp} vectorEffect="non-scaling-stroke" strokeLinejoin="miter" strokeLinecap="butt" />
    </svg>
  );
}
