"use client";

import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";

export function SignOutButton() {
  const router = useRouter();
  return <button className="sidebar-logout" onClick={async () => { await authClient.signOut(); router.replace("/login"); router.refresh(); }}>Cerrar sesión <span aria-hidden="true">↗</span></button>;
}
