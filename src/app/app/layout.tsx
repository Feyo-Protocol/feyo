import type { ReactNode } from "react";
import Link from "next/link";
import { PrivacySettingsProvider } from "@/components/privacy/PrivacySettings";
import { ThemeChoice } from "@/components/ThemeChoice";
import { LanguageChoice } from "@/components/LocaleProvider";
import WorkspaceMenu from "./WorkspaceMenu";

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <PrivacySettingsProvider><WorkspaceMenu />{children}<div className="workspace-prefs"><nav className="privacy-shortcut" aria-label="Workspace privacy"><Link href="/app/privacy">Privacy &amp; saved data</Link></nav><ThemeChoice /><LanguageChoice /></div></PrivacySettingsProvider>;
}
