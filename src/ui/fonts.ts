import { Fraunces, Manrope } from "next/font/google";

/**
 * CRED display serif + sans, loaded once on <html> so every surface (auth, 404,
 * global-error, admin) resolves --pop-serif / --font-mk-sans. Group layouts that
 * declare the same variables keep working; the innermost declaration wins.
 */
export const displayFont = Fraunces({
  subsets: ["latin"],
  style: ["normal", "italic"],
  variable: "--font-pop-display",
  display: "swap",
});
export const sansFont = Manrope({ subsets: ["latin"], variable: "--font-mk-sans", display: "swap" });
