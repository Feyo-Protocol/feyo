import type { ReactNode } from "react";
import Link from "next/link";
import { PrivacySettingsProvider } from "@/components/privacy/PrivacySettings";
import { ThemeChoice } from "@/components/ThemeChoice";
import WorkspaceMenu from "./WorkspaceMenu";

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <PrivacySettingsProvider><WorkspaceMenu />{children}<nav className="privacy-shortcut" aria-label="Workspace privacy"><Link href="/app/privacy">Privacy &amp; saved data</Link></nav><ThemeChoice /></PrivacySettingsProvider>;
}
