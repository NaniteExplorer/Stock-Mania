import Link from "next/link";
import styles from "./filter-links.module.css";

type FilterLink = { href: string; label: string; count?: number; current: boolean };

/** A row of filter options that are links (server-rendered, URL-backed). The current one is marked for assistive tech. */
function FilterLinks({ label, options }: { label: string; options: readonly FilterLink[] }) {
  return <nav aria-label={label} className={styles.bar}>
    {options.map((o) => <Link key={o.label} href={o.href} scroll={false} className={styles.link} aria-current={o.current ? "true" : undefined}>
      {o.label}{o.count !== undefined && <span className={styles.count}>{o.count}</span>}
    </Link>)}
  </nav>;
}

export { FilterLinks, type FilterLink };
