import { LocaleProvider, LanguageChoice } from "@/components/LocaleProvider";
import { OfflineSupport } from "@/components/OfflineSupport";
import { connection } from "next/server";
import { rootMetadata } from "@/lib/seo/metadata";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import "./app/workspace.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata = { ...rootMetadata, manifest: "/manifest.webmanifest" };

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Render with the current request’s CSP nonce, never a cached HTML shell.
  await connection();
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col"><LocaleProvider>{children}<LanguageChoice /><OfflineSupport /></LocaleProvider></body>
    </html>
  );
}
