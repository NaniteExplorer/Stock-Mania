"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Command } from "cmdk";
import { Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { searchPages } from "@/ui/nav";
import styles from "@/ui/shell/shell.module.css";

/** Go to any page. Navigation only: it must never run an action (DESIGN D6). */
export default function QuickSearch() {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const opener = React.useRef<Element | null>(null);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (typeof event.key !== "string" || event.key.toLowerCase() !== "k" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      if (event.repeat) return;
      // Leaving from inside an open form would lose the draft, so another dialog keeps the key.
      const other = document.querySelector("dialog[open], [role='dialog'][data-state='open'], [role='alertdialog'][data-state='open']");
      if (other === null) opener.current = document.activeElement;
      setQuery("");
      setOpen((now) => (now ? false : other === null));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };

  return <>
    <button type="button" className={styles.syncButton} onClick={(event) => { opener.current = event.currentTarget; setQuery(""); setOpen(true); }} aria-label="Search pages" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K">
      <Search className="h-4 w-4" aria-hidden="true" />
      <kbd className={styles.searchKey} aria-hidden="true">Ctrl K</kbd>
    </button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className={`${styles.popTokens} ${styles.search}`} showCloseButton={false}
        onCloseAutoFocus={(event) => { event.preventDefault(); if (opener.current instanceof HTMLElement) opener.current.focus(); }}>
        <DialogTitle className="sr-only">Search pages</DialogTitle>
        <DialogDescription className="sr-only">Type a page name, then press Enter to open it.</DialogDescription>
        <Command label="Pages" loop data-command-palette shouldFilter={false}>
          <Command.Input value={query} onValueChange={setQuery} className={styles.searchInput} placeholder="Go to a page" />
          <Command.List className={styles.searchList}>
            <Command.Empty className={styles.searchEmpty}>No page matches.</Command.Empty>
            {searchPages(query).map((group) => (
              <Command.Group key={group.label} heading={group.label} className={styles.searchGroup}>
                {group.items.map(({ href, label, icon: Icon }) => (
                  <Command.Item key={href} value={label} className={styles.searchItem} onSelect={() => go(href)}>
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    {label}
                  </Command.Item>
                ))}
              </Command.Group>
            ))}
          </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  </>;
}
