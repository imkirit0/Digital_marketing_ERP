import type { Metadata } from "next";
import { Anek_Malayalam, Anek_Tamil, Inter, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const latin = Inter({ subsets: ["latin"], variable: "--latin" });
const display = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--display" });
const malayalam = Anek_Malayalam({ subsets: ["malayalam"], variable: "--malayalam", preload: false });
const tamil = Anek_Tamil({ subsets: ["tamil"], variable: "--tamil", preload: false });

export const metadata: Metadata = { title: "Marketing Operations", robots: { index: false } };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-IN" className={`${latin.variable} ${display.variable} ${malayalam.variable} ${tamil.variable}`}>
      <body>{children}</body>
    </html>
  );
}
