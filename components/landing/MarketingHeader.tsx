"use client";

import Link from "next/link";
import { useState } from "react";
import { Menu, X } from "lucide-react";
import s from "./landing.module.css";
import { Wordmark } from "./Wordmark";
import SymbolSearch from "./SymbolSearch";

const links = [
  { href: "#markets", label: "Markets" },
  { href: "#features", label: "Features" },
  { href: "#security", label: "Security" },
];

const MarketingHeader = ({ isAuthed }: { isAuthed: boolean }) => {
  const [open, setOpen] = useState(false);
  const primaryHref = isAuthed ? "/dashboard" : "/sign-up";
  const primaryLabel = isAuthed ? "Open dashboard" : "Get started";

  return (
    <nav className={s.top} aria-label="Primary">
      <div className={`${s.w} ${s.topRow}`}>
        <Wordmark />
        <div className={s.links}>
          {links.map((l) => (
            <a key={l.href} href={l.href}>
              {l.label}
            </a>
          ))}
          {!isAuthed && <Link href="/sign-in">Sign in</Link>}
        </div>
        <SymbolSearch variant="header" label="Search any stock, index or ETF" />
        <Link href={primaryHref} className={s.topCta}>
          {primaryLabel}
        </Link>
        <button
          type="button"
          className={s.menuBtn}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls="marketing-menu"
          aria-label={open ? "Close menu" : "Open menu"}
        >
          {open ? <X size={18} aria-hidden /> : <Menu size={18} aria-hidden />}
        </button>
      </div>
      {open && (
        <div id="marketing-menu" className={s.drawer}>
          <div className={s.w}>
            <SymbolSearch label="Search any stock, index or ETF" />
            {links.map((l) => (
              <a key={l.href} href={l.href} onClick={() => setOpen(false)}>
                {l.label}
              </a>
            ))}
            {!isAuthed && <Link href="/sign-in">Sign in</Link>}
            <Link href={primaryHref}>{primaryLabel}</Link>
          </div>
        </div>
      )}
    </nav>
  );
};

export default MarketingHeader;
