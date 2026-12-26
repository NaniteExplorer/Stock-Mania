import type { Metadata } from "next";
import { Inter, IBM_Plex_Mono } from "next/font/google";
import "./globals.css";
import React from "react";
import { Toaster } from "@/components/ui/sonner";
import { BRAND } from "@/branding/brand";
import { displayFont, sansFont } from "@/ui/fonts";
import states from "@/ui/states/states.module.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  weight: ["400", "500"],
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: BRAND.name,
    template: `%s | ${BRAND.name}`,
  },
  description: BRAND.description,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} ${plexMono.variable} ${displayFont.variable} ${sansFont.variable}`} data-scroll-behavior="smooth">
      <body className="antialiased">
        {children}
        {/* CRED toasts: flat #141414-ish surface, hairline, square, gain/loss edge. Library
            defaults (components/ui/sonner.tsx, Codex) are overridden from the mount point. */}
        <Toaster
          theme="dark"
          className={states.toaster}
          duration={5000}
          // Below the 64px app header, so a message never covers its buttons.
          offset={{ top: 76 }}
          mobileOffset={{ top: 76 }}
          style={{ "--border-radius": "0px", "--normal-bg": "var(--pop-menu)", "--normal-text": "var(--pop-t9)", "--normal-border": "var(--pop-hairline)" } as React.CSSProperties}
          toastOptions={{
            classNames: {
              toast: states.toast,
              title: states.toastTitle,
              description: states.toastDescription,
              success: states.toastSuccess,
              error: states.toastError,
              warning: states.toastWarning,
              info: states.toastInfo,
              closeButton: states.toastClose,
              actionButton: states.toastAction,
            },
          }}
        />
      </body>
    </html>
  );
}
