import Link from "next/link";
import { BrandMark } from "@/components/Logo";
import s from "@/ui/states/states.module.css";

/**
 * SHELL-001: the root 404 for URLs that match no route. It renders inside the
 * root layout only (no app shell, no session needed), so it carries its own
 * CRED ground via the states module (.popTokens).
 */
export default function NotFound() {
  return (
    <main className={s.screen}>
      <Link href="/" aria-label="stockMania home" className={s.link}>
        <BrandMark />
      </Link>
      <span className={s.eyebrow}>Error 404</span>
      <h1 className={s.title}>Page not found</h1>
      <p className={s.body}>There is no page at this address.</p>
      <div className={s.actions}>
        <Link href="/dashboard" className={s.cta}>Back to Net Worth</Link>
        <Link href="/" className={s.link}>Home</Link>
      </div>
    </main>
  );
}
