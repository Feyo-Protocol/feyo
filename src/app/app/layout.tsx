import type { ReactNode } from "react";
import WorkspaceMenu from "./WorkspaceMenu";
import { ThemeChoice } from "@/components/ThemeChoice";

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <><WorkspaceMenu />{children}<ThemeChoice /></>;
}
