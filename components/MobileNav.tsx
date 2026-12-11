"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";
import { MOBILE_NAV_ITEMS, NAV_GROUPS, activeNavHref } from "@/ui/nav";
import styles from "@/ui/shell/shell.module.css";

/**
 * Below `lg`: the bottom bar of primary destinations plus a "More" sheet listing
 * every nav item (SHELL-007). The sheet is a disclosure: the button carries
 * `aria-expanded`/`aria-controls`, Escape closes it and returns focus to the
 * button, and following a link closes it.
 */
const MobileNav = () => {
  const pathname = usePathname() ?? "";
  const active = activeNavHref(pathname);
  const [open, setOpen] = React.useState(false);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const sheetId = React.useId();

  React.useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const inPrimary = MOBILE_NAV_ITEMS.some((item) => item.href === active);

  return (
    <>
      {open && (
        <div
          id={sheetId}
          className={styles.sheet}
        >
          <nav aria-label="All pages">
            <Link href="/" className={styles.backHome} onClick={() => setOpen(false)}>
              Back to home
            </Link>
            {NAV_GROUPS.map((group) => (
              <div key={group.label} className={styles.group}>
                <p className={styles.groupLabel}>{group.label}</p>
                <ul className={styles.list}>
                  {group.items.map(({ href, label, icon: Icon }) => (
                    <li key={href}>
                      <Link
                        href={href}
                        aria-current={active === href ? "page" : undefined}
                        className={styles.item}
                        onClick={() => setOpen(false)}
                      >
                        <Icon className={styles.itemIcon} aria-hidden="true" />
                        {label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
      )}
      <nav className={styles.bottomBar} aria-label="Primary">
        {MOBILE_NAV_ITEMS.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            aria-current={active === href ? "page" : undefined}
            className={`${styles.tab} ${active === href ? styles.tabActive : ""}`}
            onClick={() => setOpen(false)}
          >
            <Icon className={styles.tabIcon} aria-hidden="true" />
            {label}
          </Link>
        ))}
        <button
          ref={buttonRef}
          type="button"
          aria-expanded={open}
          aria-controls={open ? sheetId : undefined}
          className={`${styles.tab} ${open || (!inPrimary && active !== null) ? styles.tabActive : ""}`}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? <X className={styles.tabIcon} aria-hidden="true" /> : <Menu className={styles.tabIcon} aria-hidden="true" />}
          More
        </button>
      </nav>
    </>
  );
};

export default MobileNav;
