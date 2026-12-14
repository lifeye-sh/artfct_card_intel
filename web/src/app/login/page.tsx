import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getAuthConfigStatus, getCurrentAdminSession } from "@/lib/auth";
import { LoginForm } from "@/components/LoginForm";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const session = await getCurrentAdminSession();
  if (session) {
    redirect("/");
  }
  const cfg = getAuthConfigStatus();
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] p-4">
      <Suspense fallback={null}>
        <LoginForm authConfigured={cfg.configured} defaultUsername={cfg.adminUser} />
      </Suspense>
    </div>
  );
}
