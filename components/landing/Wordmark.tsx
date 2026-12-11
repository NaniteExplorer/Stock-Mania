import Link from "next/link";
import { BrandMark } from "@/components/Logo";
import s from "./landing.module.css";

/** Landing wordmark: the canonical brand lockup (same as the app shell). Links to `/`. */
export function Wordmark() {
  return (
    <Link href="/" className={s.logo} aria-label="stockMania home">
      <BrandMark />
    </Link>
  );
}
