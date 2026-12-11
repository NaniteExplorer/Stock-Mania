"use client";

import "./globals.css";
import Link from "next/link";
import { BrandMark } from "@/components/Logo";
import { displayFont, sansFont } from "@/ui/fonts";
import s from "@/ui/states/states.module.css";

/**
 * Replaces the root layout when it throws (Next 16 file convention: own <html>/<body>,
 * Client Component, <title> instead of metadata). CRED ground, one retry CTA.
 */
export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <html lang="en" className={`${displayFont.variable} ${sansFont.variable}`}>
      <body>
        <title>Something went wrong | stockMania</title>
        <main className={s.screen} role="alert">
          <BrandMark />
          <span className={s.eyebrow}>Unexpected error</span>
          <h1 className={s.title}>Something went wrong</h1>
          <p className={s.body}>Your saved data is unchanged. Try again in a moment.</p>
          {error.digest && <p className={s.mono}>Reference {error.digest}</p>}
          <div className={s.actions}>
            <button type="button" onClick={() => retry()} className={s.cta}>Try again</button>
            <Link href="/" className={s.link}>Home</Link>
          </div>
        </main>
      </body>
    </html>
  );
}
