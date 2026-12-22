import type { ReactNode } from "react";
import Link from "next/link";
import { PrivacySettingsProvider } from "@/components/privacy/PrivacySettings";
import { ThemeChoice } from "@/components/ThemeChoice";

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <PrivacySettingsProvider>{children}<nav className="privacy-shortcut" aria-label="Workspace privacy"><Link href="/app/privacy">Privacy &amp; saved data</Link></nav><ThemeChoice /></PrivacySettingsProvider>;
}
