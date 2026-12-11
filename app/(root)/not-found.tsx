import Link from "next/link";
import s from "@/ui/states/states.module.css";

/**
 * SHELL-001: rendered inside the app shell (sidebar, header, mobile nav) when a
 * page under `(root)` calls `notFound()` — e.g. an unknown account or holding id.
 */
export default function NotFound() {
  return (
    <section className={s.block}>
      <span className={s.eyebrow}>Error 404</span>
      <h1 className={s.title}>Page not found</h1>
      <p className={s.body}>This page does not exist, or the record it points to has been removed.</p>
      <div className={s.actions}>
        <Link href="/dashboard" className={s.cta}>Back to Net Worth</Link>
      </div>
    </section>
  );
}
