import Link from "next/link";

/**
 * Lo que se ve al instante mientras se abre una pantalla del panel (antes se quedaba la pantalla anterior, sin ninguna
 * señal de que algo pasaba). Tiene la misma forma que el panel (menú lateral, barra superior y contenido), así que al
 * llegar los datos solo se rellenan los huecos. No pide nada al servidor ni conoce al usuario.
 */
export default function DashboardLoading() {
  return <main className="workspace-shell" role="status" aria-busy="true" aria-live="polite">
    <span className="skeleton-label">Cargando…</span>
    <aside className="workspace-sidebar" aria-hidden="true">
      <Link href="/" className="brand workspace-brand" tabIndex={-1}><span className="brand-mark"><span /></span><span>clip<span className="brand-accent">ia</span></span></Link>
      <div className="skeleton skeleton-channel" />
      <div className="workspace-nav">{Array.from({ length: 5 }, (_, index) => <div className="skeleton skeleton-nav" key={index} />)}</div>
      <div className="sidebar-bottom"><div className="skeleton skeleton-account" /></div>
    </aside>
    <section className="workspace-main" aria-hidden="true">
      <header className="workspace-topbar"><div className="skeleton skeleton-crumb" /><div className="topbar-right"><span className="avatar-small" /></div></header>
      <div className="workspace-content">
        <div className="skeleton skeleton-kicker" />
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-subtitle" />
        <div className="skeleton-grid">{Array.from({ length: 3 }, (_, index) => <div className="skeleton skeleton-card" key={index} />)}</div>
      </div>
    </section>
  </main>;
}
