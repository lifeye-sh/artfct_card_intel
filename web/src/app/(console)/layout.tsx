import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { getCurrentAdminSession } from "@/lib/auth";
import { ConsoleShell } from "@/components/ConsoleShell";

export const dynamic = "force-dynamic";

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const session = await getCurrentAdminSession();
  if (!session) {
    redirect("/login");
  }
  return <ConsoleShell actor={session.sub}>{children}</ConsoleShell>;
}
