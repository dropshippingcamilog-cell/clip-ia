"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import { authClient } from "@/lib/auth-client";

/** Sign-in for the owner account. Only shown when LOCAL_MODE is off. */
export function AuthForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await authClient.signIn.email({ email, password, callbackURL: "/dashboard" });
      if (result.error) throw new Error(result.error.message);
      router.replace("/dashboard");
      router.refresh();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "No se pudo completar la solicitud.";
      setError(message.includes("fetch") || message.includes("Network")
        ? "El servicio de autenticación no está disponible. Revisa PostgreSQL y la configuración del servidor."
        : message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell">
      <Link href="/" className="brand auth-brand"><span className="brand-mark"><span /></span><span>clip<span className="brand-accent">ia</span></span></Link>
      <section className="auth-card">
        <div className="auth-kicker"><span className="eyebrow-dot" /> ESPACIO PRIVADO</div>
        <h1>Qué bueno tenerte de vuelta.</h1>
        <p className="auth-description">Accede a tus proyectos y continúa donde lo dejaste.</p>
        <form onSubmit={submit} className="auth-form">
          <label>Correo electrónico<input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254} /></label>
          <label>Contraseña<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required maxLength={128} /></label>
          {error && <div className="form-message form-error" role="alert">{error}</div>}
          <button className="button button-dark auth-submit" type="submit" disabled={busy}>{busy ? "Procesando…" : "Iniciar sesión"}<span aria-hidden="true">↗</span></button>
        </form>
        <p className="auth-help">¿Olvidaste la contraseña? Cámbiala en este PC con <code>npm run owner:password</code>.</p>
      </section>
      <p className="auth-footnote">Al continuar, confirmas que tienes autorización para procesar los archivos que subas.</p>
    </main>
  );
}
