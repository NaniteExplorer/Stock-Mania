import Link from "next/link";
import s from "./landing.module.css";

export default function ClosingCta({ isAuthed }: { isAuthed: boolean }) {
  const primaryHref = isAuthed ? "/dashboard" : "/sign-up";
  const primaryLabel = isAuthed ? "Open dashboard" : "Start for free";
  return (
    <section className={s.closing} aria-labelledby="closing-title">
      <div className={s.w}>
        <div className={s.eb}>Begin</div>
        <h2 id="closing-title" className={s.h2}>
          see everything you own. <em>in one place.</em>
        </h2>
        <div className={s.closingCtas}>
          <Link href={primaryHref} className={s.pop}>
            {primaryLabel} <span aria-hidden="true">→</span>
          </Link>
          {!isAuthed && (
            <Link href="/sign-in" className={s.textLink}>
              I already have an account
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}
