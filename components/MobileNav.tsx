"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";
import { MOBILE_NAV_ITEMS, NAV_GROUPS, activeNavHref } from "@/ui/nav";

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
          className="fixed inset-x-0 bottom-14 z-50 max-h-[70vh] overflow-y-auto border-t border-gray-600 bg-gray-800/95 px-3 py-3 backdrop-blur-xl lg:hidden"
        >
          <nav aria-label="All pages">
            {NAV_GROUPS.map((group) => (
              <div key={group.label}>
                <p className="side-group-label">{group.label}</p>
                <ul className="flex flex-col gap-0.5">
                  {group.items.map(({ href, label, icon: Icon }) => (
                    <li key={href}>
                      <Link
                        href={href}
                        aria-current={active === href ? "page" : undefined}
                        className={`side-link ${active === href ? "side-link-active" : ""}`}
                        onClick={() => setOpen(false)}
                      >
                        <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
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
      <nav className="bottom-nav" aria-label="Primary">
        {MOBILE_NAV_ITEMS.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            aria-current={active === href ? "page" : undefined}
            className={`bottom-link ${active === href ? "bottom-link-active" : ""}`}
            onClick={() => setOpen(false)}
          >
            <Icon className="h-5 w-5" aria-hidden="true" />
            {label}
          </Link>
        ))}
        <button
          ref={buttonRef}
          type="button"
          aria-expanded={open}
          aria-controls={open ? sheetId : undefined}
          className={`bottom-link ${open || (!inPrimary && active !== null) ? "bottom-link-active" : ""}`}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? <X className="h-5 w-5" aria-hidden="true" /> : <Menu className="h-5 w-5" aria-hidden="true" />}
          More
        </button>
      </nav>
    </>
  );
};

export default MobileNav;
