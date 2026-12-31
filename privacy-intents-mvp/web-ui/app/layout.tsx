import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ThemeProvider } from "@/lib/theme";
import "./globals.css";

const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL || "https://trivium-production-9d19250e.up.railway.app";

const SITE_NAME = "Trivium";
const SITE_TITLE = "Trivium — Privacy Firewall for AI Wallets";
const SITE_DESCRIPTION =
  "Trivium is the privacy firewall and sidecar for AI wallets on BNB Chain and NEAR Intents — Planner, Firewall and Validator with human-in-the-loop WARN review, redacted audit trails and a local Manifest V3 Chrome extension. Dry-run only.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: SITE_NAME,
  title: {
    default: SITE_TITLE,
    template: `%s · ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  robots: { index: false, follow: false },
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fbfbfb" },
    { media: "(prefers-color-scheme: dark)", color: "#030303" },
  ],
  colorScheme: "light dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <ThemeProvider defaultTheme="system">
          <div className="app-backdrop" aria-hidden="true" />
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
