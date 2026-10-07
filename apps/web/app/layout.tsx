import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "NEXUS · infrastructure dependency map",
  description: "Interactive infrastructure dependency map on a synthetic network: cables, landing stations, power and data centres, cascading failure, traffic rerouting under capacity, Monte Carlo resilience and remediation.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#020308" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
