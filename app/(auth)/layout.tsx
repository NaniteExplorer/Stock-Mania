import Link from "next/link";
import { BrandMark } from "@/components/Logo";
import { getOptionalSession } from "@/infra/auth/session";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { ArrowLeft, Landmark, LineChart, ShieldCheck, Sparkles, Star } from "lucide-react";
import s from "./auth.module.css";

const highlights = [
  { icon: LineChart, label: "Net worth", desc: "Every asset in one view" },
  { icon: Landmark, label: "Accounts", desc: "Bank, cash & deposits" },
  { icon: Star, label: "Watchlists", desc: "Track what matters" },
  { icon: Sparkles, label: "AI signals", desc: "Context, not advice" },
];

const Layout = async ({ children }: { children: React.ReactNode }) => {
  await connection();

  const session = await getOptionalSession();
  if (session?.user) redirect("/dashboard");

  return (
    <main className={s.page}>
      {/* Left — form */}
      <section className={s.formCol}>
        <div className={s.topBar}>
          <Link href="/" className={s.brandLink} aria-label="stockMania home">
            <BrandMark />
          </Link>
          <Link href="/" className={s.homeLink}>
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Home
          </Link>
        </div>

        <div className={s.formWrap}>
          <div className={s.formInner}>{children}</div>
        </div>
      </section>

      {/* Right — flat CRED panel */}
      <section className={s.aside} aria-label="Why stockMania">
        <span className={s.eyebrow}>
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
          Broker-ready architecture
        </span>
        <h2 className={s.asideTitle}>
          Your whole <em>net worth</em>, in one place
        </h2>
        <p className={s.asideLede}>
          Bank accounts, stocks, ETFs, ESOPs and assets — tracked alongside live markets and AI signals.
        </p>
        <ul className={s.list}>
          {highlights.map(({ icon: Icon, label, desc }) => (
            <li key={label} className={s.listItem}>
              <Icon className={s.listIcon} aria-hidden />
              <span>
                <span className={s.listLabel}>{label}</span>
                <span className={s.listDesc}>{desc}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
};

export default Layout;
