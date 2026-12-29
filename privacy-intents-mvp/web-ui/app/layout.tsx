import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ThemeProvider } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: "Confidential Intents Guard — Privacy Firewall for AI Wallets",
  description:
    "Privacy firewall and sidecar for AI wallets on BNB Chain and NEAR Intents — Planner, Firewall and Validator with human-in-the-loop WARN review, redacted audit trails and a local Manifest V3 Chrome extension. Dry-run only.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#070a11",
  colorScheme: "dark",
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
