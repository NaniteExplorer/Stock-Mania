"use client";

import * as React from "react";
import styles from "./settings.module.css";

export interface SettingsSectionLink { id: string; label: string }

/**
 * Picks the section being read: the last one whose top has passed the reading line
 * (just under the sticky header). Kept as a class so the rule is testable without a DOM.
 */
export class SettingsSectionTracker {
  constructor(private readonly readingLine: number) {}

  current(tops: readonly { id: string; top: number }[], fallback: string): string {
    let found = fallback;
    for (const section of tops) if (section.top <= this.readingLine) found = section.id;
    return found;
  }
}

/** Below the sticky header on desktop, and below header + tab strip on tablet and phone. */
const READING_LINE_PX = 140;

/** In-page section index: sticky vertical list on desktop, sticky scrolling tab strip on tablet and phone. */
export default function SettingsSectionNav({ sections, current }: { sections: readonly SettingsSectionLink[]; current: string }) {
  const [active, setActive] = React.useState(current);

  React.useEffect(() => {
    const tracker = new SettingsSectionTracker(READING_LINE_PX);
    let frame = 0;
    const update = () => {
      frame = 0;
      const tops = sections.flatMap((s) => {
        const el = document.getElementById(s.id);
        return el ? [{ id: s.id, top: el.getBoundingClientRect().top }] : [];
      });
      // At the very bottom the last section may never reach the line: select it anyway.
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      setActive(atEnd && tops.length ? tops[tops.length - 1].id : tracker.current(tops, sections[0]?.id ?? current));
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [sections, current]);

  const listRef = React.useRef<HTMLUListElement>(null);
  // Keep the active tab visible in the horizontal strip (tablet and phone).
  React.useEffect(() => {
    const list = listRef.current;
    if (!list || list.scrollWidth <= list.clientWidth) return;
    const link = list.querySelector<HTMLElement>('[aria-current="location"]');
    if (!link) return;
    const left = link.offsetLeft - (list.clientWidth - link.offsetWidth) / 2;
    list.scrollTo({ left, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [active]);

  return (
    <nav aria-label="Settings sections" className={styles.nav}>
      <ul ref={listRef} className={styles.navList}>
        {sections.map((s) => (
          <li key={s.id}>
            <a href={`#${s.id}`} className={styles.navLink} aria-current={s.id === active ? "location" : undefined}>
              <span className={styles.navMark} aria-hidden="true" />
              {s.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
