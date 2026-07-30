import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Vermogen — Beleggingen Tracker",
  description: "Lokale beleggingstracker met cashledger, reconciliatie en transparante analyse in de browser.",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="nl">
      <body>{children}</body>
    </html>
  );
}
