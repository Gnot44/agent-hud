import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agent HUD — Antigravity × AIVA Tactical Monitor",
  description: "Low-RAM Local Real-Time Multi-Agent Observability & Global-Rule Guardrail HUD",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="th" className="dark">
      <body className="bg-[#0B0F17] text-slate-100 antialiased selection:bg-cyan-500/30">
        {children}
      </body>
    </html>
  );
}
