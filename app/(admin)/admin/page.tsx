import type { Metadata } from "next";
import s from "@/ui/states/states.module.css";

export const metadata: Metadata = { title: "Admin", robots: { index: false, follow: false } };

/** Placeholder only — no data is read here until the admin dashboard is specified. */
export default function AdminPage() {
  return (
    <main className={`${s.screen} ${s.screenLeft}`}>
      <span className={s.eyebrow}>Admin</span>
      <h1 className={s.title}>Admin — coming soon</h1>
    </main>
  );
}
