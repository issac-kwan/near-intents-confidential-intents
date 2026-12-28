import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Confidential Intents Guard",
  description:
    "Privacy-aware 3-agent intent console for NEAR Intents — Planner, Firewall and Validator with human-in-the-loop WARN review. Dry-run only.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#070a11",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="app-backdrop" aria-hidden="true" />
        {children}
      </body>
    </html>
  );
}
