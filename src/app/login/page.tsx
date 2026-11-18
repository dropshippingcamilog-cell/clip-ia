import { redirect } from "next/navigation";
import { AuthForm } from "@/app/auth-form";
import { isLocalMode } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default function LoginPage() {
  // In single-user local mode there is no login: go straight to the workspace.
  if (isLocalMode()) redirect("/dashboard");
  return <AuthForm />;
}
