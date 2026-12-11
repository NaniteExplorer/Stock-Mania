import s from "@/components/landing/landing.module.css";
import x from "@/components/landing/explorer.module.css";

export default function Loading() {
  return (
    <section className={x.page} aria-busy="true">
      <div className={s.w}>
        <p className={s.muted}>Loading symbol…</p>
      </div>
    </section>
  );
}
