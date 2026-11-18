import Link from "next/link";
import type { ReactNode } from "react";
import { SignOutButton } from "@/app/dashboard/sign-out";
import { BackgroundJobsIndicator } from "@/app/dashboard/background-jobs-indicator";
import { isLocalMode } from "@/lib/auth";
import { ChannelSwitcher } from "@/app/dashboard/channel-switcher";
import { Icon } from "@/app/icons";

type ShellUser = { name: string; role?: string | null };
type NavKey = "home" | "media" | "analyze" | "project" | "admin" | "publication";

/** Sidebar + top bar layout shared by every signed-in page. */
export function AppShell({ user, active, crumbs, children }: { user: ShellUser; active: NavKey; crumbs: Array<{ label: string; href?: string }>; children: ReactNode }) {
  const initial = user.name.slice(0, 1).toUpperCase();
  return <main className="workspace-shell">
    <aside className="workspace-sidebar">
      <Link href="/" className="brand workspace-brand"><span className="brand-mark"><span /></span><span>clip<span className="brand-accent">ia</span></span></Link>
      <ChannelSwitcher />
      <nav className="workspace-nav" aria-label="Navegación">
        <Link className={`nav-item${active === "home" ? " active" : ""}`} href="/dashboard"><span className="nav-icon"><Icon name="home" /></span> Inicio</Link>
        <Link className={`nav-item${active === "media" ? " active" : ""}`} href="/dashboard/media"><span className="nav-icon"><Icon name="library" /></span> Multimedia</Link>
        <Link className={`nav-item${active === "analyze" ? " active" : ""}`} href="/dashboard/analyze"><span className="nav-icon"><Icon name="search" /></span> Analizar</Link>
        {active === "project" && <span className="nav-item active"><span className="nav-icon"><Icon name="folder" /></span> Proyecto</span>}
        <span className="nav-item disabled" aria-disabled="true"><span className="nav-icon"><Icon name="sparkles" /></span> Resúmenes <small>Pronto</small></span>
        <Link className={`nav-item${active === "publication" ? " active" : ""}`} href="/dashboard/publicaciones"><span className="nav-icon"><Icon name="send" /></span> Publicación</Link>
        {user.role === "owner" && <Link className={`nav-item${active === "admin" ? " active" : ""}`} href="/admin"><span className="nav-icon"><Icon name="settings" /></span> Administración</Link>}
      </nav>
      <div className="sidebar-bottom">
        <div className="account-chip"><span className="account-avatar">{initial}</span><span><b>{user.name}</b><small>{user.role === "owner" ? "Propietario" : "Cuenta personal"}</small></span></div>
        {isLocalMode() ? <span className="sidebar-logout">Modo local · sin contraseña</span> : <SignOutButton />}
      </div>
    </aside>
    <section className="workspace-main">
      <header className="workspace-topbar">
        <nav className="breadcrumbs" aria-label="Ruta">{crumbs.map((crumb, index) => <span key={crumb.label}>{index > 0 && <span className="crumb-divider">/</span>}{crumb.href ? <Link href={crumb.href}>{crumb.label}</Link> : <b>{crumb.label}</b>}</span>)}</nav>
        <div className="topbar-right"><BackgroundJobsIndicator /><span className="private-badge"><i /> Archivos privados</span><span className="avatar-small" aria-hidden="true">{initial}</span></div>
      </header>
      <div className="workspace-content">{children}</div>
    </section>
  </main>;
}
