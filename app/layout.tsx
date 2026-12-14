import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import localFont from "next/font/local";
import "./globals.css";
import "./panels.css";
import "./library-effects.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const brunoAce = localFont({
  src: "../public/BrunoAce-Regular.woff2",
  variable: "--font-bruno-ace",
  weight: "400",
});

export const metadata: Metadata = {
  title: "Omni",
  description:
    "Search any music artist and travel backward to their roots or forward to the artists they shaped, on a living canvas of influence.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${brunoAce.variable}`}
    >
      <head>
        <link rel="preconnect" href="https://cdn-images.dzcdn.net" />
        <link rel="dns-prefetch" href="https://cdn-images.dzcdn.net" />
      </head>
      <body className="[&_.glass]:border-0! [&_.glass]:border-none!">
        {children}
      </body>
    </html>
  );
}
