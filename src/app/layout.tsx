import { headers } from "next/headers";
import { LocaleProvider, LanguageChoice } from "@/components/LocaleProvider";
import { OfflineSupport } from "@/components/OfflineSupport";
import { connection } from "next/server";
import { ThemeSync } from "@/components/ThemeChoice";
import { themeInitScript } from "@/lib/theme";
import { consoleRedactionScript } from "@/lib/reliability/console-redaction";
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
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html
      lang="en"
      // The theme script sets data-theme before React starts.
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      {/* Both run before the first paint and the framework. Browsers hide the nonce attribute, so React must not compare it. */}
      <head>
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: themeInitScript() }} />
        {process.env.NODE_ENV === "production" && <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: consoleRedactionScript() }} />}
      </head>
      <body className="min-h-full flex flex-col"><ThemeSync /><LocaleProvider>{children}<LanguageChoice /><OfflineSupport /></LocaleProvider></body>
    </html>
  );
}
