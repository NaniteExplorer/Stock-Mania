"use client";

import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import { AMOUNTS_COOKIE, maskSpans } from "@/ui/amount-mask";
import styles from "@/ui/shell/shell.module.css";

const HIGHLIGHT = "kosh-amounts";
const SKIP = "script, style, noscript, textarea";

/**
 * Installs the ::highlight() paint rule once, at runtime. It is not in a stylesheet because
 * the build's CSS parser (Lightning CSS) does not know ::highlight() yet and warns on every build;
 * the browser that runs this code does, since it is only reached where CSS.highlights exists.
 */
class AmountHighlightStyle {
  private static readonly ID = "kosh-amounts-highlight";
  static install(): void {
    if (document.getElementById(AmountHighlightStyle.ID)) return;
    const style = document.createElement("style");
    style.id = AmountHighlightStyle.ID;
    style.textContent = `::highlight(${HIGHLIGHT}) { color: transparent; background-color: var(--amount-mask); text-shadow: none; }`;
    document.head.appendChild(style);
  }
}

/**
 * Paints over every amount in the document and keeps doing so as it changes.
 * Highlights leave the DOM alone, so React never sees a difference. An observer
 * callback runs before the next paint, so new content is covered when it first shows.
 * SVG text takes no highlight, so those labels are marked and hidden by CSS. A shape whose
 * <title> holds an amount is marked too, and CSS stops it opening its tooltip.
 */
function maskDocument(): () => void {
  const root = document.documentElement;
  if (!("highlights" in CSS) || typeof Highlight === "undefined") {
    root.dataset.amounts = "covered";
    return () => { delete root.dataset.amounts; };
  }
  AmountHighlightStyle.install();
  const apply = () => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, (node) =>
      node.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    const highlight = new Highlight();
    const svgText = new Set<Element>();
    for (const { index, start, end } of maskSpans(nodes.map((node) => node.data))) {
      const node = nodes[index];
      const label = node.parentElement?.closest("svg text") ?? node.parentElement?.closest("svg title")?.parentElement;
      if (label) svgText.add(label);
      else highlight.add(new StaticRange({ startContainer: node, startOffset: start, endContainer: node, endOffset: end }));
    }
    for (const old of document.querySelectorAll("[data-amount]")) if (!svgText.has(old)) old.removeAttribute("data-amount");
    for (const label of svgText) label.setAttribute("data-amount", "");
    CSS.highlights.set(HIGHLIGHT, highlight);
  };
  apply();
  root.dataset.amounts = "masked";
  const observer = new MutationObserver(apply);
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  return () => {
    observer.disconnect();
    CSS.highlights.delete(HIGHLIGHT);
    for (const label of document.querySelectorAll("[data-amount]")) label.removeAttribute("data-amount");
    delete root.dataset.amounts;
  };
}

const CHOICE = "kosh:amounts";
const readChoice = () => document.cookie.split("; ").includes(`${AMOUNTS_COOKIE}=1`);
/** Pressed here, or while this page was cached or in another tab. */
function onChoice(changed: () => void) {
  document.addEventListener(CHOICE, changed);
  document.addEventListener("visibilitychange", changed);
  window.addEventListener("pageshow", changed);
  return () => {
    document.removeEventListener(CHOICE, changed);
    document.removeEventListener("visibilitychange", changed);
    window.removeEventListener("pageshow", changed);
  };
}

/** Hides amounts from someone looking at the screen. Remembered on this device. */
export default function AmountPrivacy({ initialHidden }: { initialHidden: boolean }) {
  // The cookie is the truth, not component state: Back can restore a layout rendered before the last press.
  const hidden = React.useSyncExternalStore(onChoice, readChoice, () => initialHidden);
  React.useLayoutEffect(() => (hidden ? maskDocument() : undefined), [hidden]);

  const toggle = () => {
    const next = !hidden;
    document.cookie = `${AMOUNTS_COOKIE}=${next ? "1" : "0"}; path=/; max-age=31536000; samesite=lax`;
    document.dispatchEvent(new Event(CHOICE));
  };
  const Icon = hidden ? EyeOff : Eye;
  return <>
    {/* Covers the first paint, before this script has run. Removed when amounts are shown. */}
    {hidden && <span className={styles.amountsHidden} hidden />}
    <button type="button" className={styles.syncButton} aria-pressed={hidden} aria-label="Hide amounts" onClick={toggle}>
      <Icon className="h-4 w-4" aria-hidden="true" />
    </button>
  </>;
}
