import * as React from "react";
import { Fraunces, JetBrains_Mono, Manrope } from "next/font/google";
import MarketingHeader from "@/components/landing/MarketingHeader";
import Footer from "@/components/landing/Footer";
import styles from "@/components/landing/landing.module.css";
import { getOptionalSession } from "@/infra/auth/session";

/** Same variable name as the app shell's display serif, so the two surfaces share one face. */
const display = Fraunces({
  subsets: ["latin"],
  style: ["normal", "italic"],
  // Optical-size axis: display sizes get the high-opsz cut (thin hairlines), as in the mockup.
  axes: ["opsz"],
  variable: "--font-pop-display",
  display: "swap",
});
const sans = Manrope({ subsets: ["latin"], variable: "--font-mk-sans", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mk-mono", display: "swap" });

const MarketingLayout = async ({ children }: { children: React.ReactNode }) => {
  const session = await getOptionalSession();
  const isAuthed = Boolean(session?.user);

  return (
    <div className={`marketing ${display.variable} ${sans.variable} ${mono.variable} ${styles.root}`}>
      <MarketingHeader isAuthed={isAuthed} />
      <main id="main">{children}</main>
      <Footer isAuthed={isAuthed} />
    </div>
  );
};

export default MarketingLayout;
