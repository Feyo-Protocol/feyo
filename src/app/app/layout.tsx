import type { ReactNode } from "react";
import { ThemeChoice } from "@/components/ThemeChoice";

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <>{children}<ThemeChoice /></>;
}
