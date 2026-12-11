import Link from "next/link";
import { BRAND } from "@/branding/brand";
import s from "./landing.module.css";
import { Wordmark } from "./Wordmark";

const Footer = ({ isAuthed = false }: { isAuthed?: boolean }) => {
  const columns = [
    {
      title: "Product",
      links: [
        isAuthed ? { label: "Dashboard", href: "/dashboard" } : { label: "Create account", href: "/sign-up" },
        { label: "Markets", href: "#markets" },
        { label: "Features", href: "#features" },
      ],
    },
    {
      title: "Company",
      links: [
        { label: "Security", href: "#security" },
        { label: "Contact", href: `mailto:${BRAND.email.support}` },
      ],
    },
    {
      title: "Account",
      links: isAuthed
        ? [{ label: "Open dashboard", href: "/dashboard" }]
        : [
            { label: "Sign in", href: "/sign-in" },
            { label: "Create account", href: "/sign-up" },
          ],
    },
  ];

  return (
    <footer className={s.footer}>
      <div className={s.w}>
        <div className={s.fc}>
          <div>
            <Wordmark />
            <p className={s.tagline}>A private ledger for your whole financial life.</p>
          </div>
          {columns.map((col) => (
            <div key={col.title}>
              <h2 className={s.fcTitle}>{col.title}</h2>
              <ul>
                {col.links.map((l) => (
                  <li key={l.label}>
                    <Link href={l.href} className={s.fcLink}>
                      {l.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className={s.legal}>
          <span>
            © {BRAND.copyrightYear} {BRAND.legalName}
          </span>
          <span>Informational only, not investment advice.</span>
        </div>
      </div>
    </footer>
  );
};

export default Footer;
