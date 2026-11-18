import Link from "next/link";
import { HeroRotator, SmoothHashNavigation, ToolTabs } from "@/app/landing";

// Illustrative caption styles only; these are not real clips or results.
const showcase = [
  { tag: "Podcast", caption: <>Nadie te <em>cuenta</em> esto</>, bg: "linear-gradient(160deg,#3b2a5c,#121018 70%)" },
  { tag: "Entrevista", caption: <>La clave fue <em>empezar</em></>, bg: "linear-gradient(160deg,#1d4a3a,#0d1311 70%)" },
  { tag: "Gaming", caption: <><em>¡Qué</em> jugada!</>, bg: "linear-gradient(160deg,#4a1d2e,#140c10 70%)" },
  { tag: "Clases", caption: <>Esto cambia <em>todo</em></>, bg: "linear-gradient(160deg,#1d3550,#0c1118 70%)" },
  { tag: "E-commerce", caption: <>Mira este <em>truco</em></>, bg: "linear-gradient(160deg,#55401a,#15110a 70%)" },
  { tag: "Noticias", caption: <>Lo que <em>pasó</em> hoy</>, bg: "linear-gradient(160deg,#2d2d33,#0f0f12 70%)" },
  { tag: "Vlog", caption: <>Un día <em>conmigo</em></>, bg: "linear-gradient(160deg,#164a4a,#0b1414 70%)" },
  { tag: "Deportes", caption: <>El <em>gol</em> del año</>, bg: "linear-gradient(160deg,#1f4a1d,#0c130b 70%)" },
];

const teams = [
  ["📣", "Marketing", "Convierte webinars, demos y casos de clientes en piezas listas para cada canal, con títulos y hashtags."],
  ["🎮", "Streamers y gamers", "Encuentra las jugadas y reacciones más fuertes de horas de directo y publícalas en vertical."],
  ["🎙", "Podcasters", "Cada episodio se vuelve transcripción con tiempos, frases citables y shorts con subtítulos."],
  ["🎓", "Educadores", "Extrae explicaciones completas de tus clases para atraer alumnos en redes."],
];

const steps = [
  ["Sube tu video", "MP4, MOV o WebM, o audio en MP3, M4A, WAV, FLAC u OGG. Tu archivo queda privado en tu cuenta."],
  ["La IA encuentra los momentos", "Transcribe con marcas de tiempo, analiza la conversación completa y propone los clips con más potencial."],
  ["Revisa, ajusta y descarga", "Elige encuadre y estilo de subtítulos, ajusta los cortes y descarga MP4 vertical listo para publicar."],
];

const faqs = [
  ["¿Cómo funciona?", "Subes un video o pegas un enlace. La plataforma lo transcribe, la IA elige los mejores momentos y tú decides cuáles renderizar en vertical con subtítulos."],
  ["¿Qué formatos acepta?", "Video MP4, MOV y WebM, y audio MP3, M4A, WAV, FLAC y OGG. Los audios se convierten en clips verticales con fondo y subtítulos."],
  ["¿Qué idiomas soporta?", "La transcripción detecta el idioma automáticamente, y los títulos y hashtags se escriben en el idioma del video."],
  ["¿Puedo pegar un enlace de YouTube?", "Sí. Pega un enlace de YouTube, Facebook, Instagram, TikTok, Vimeo, X, Twitch y otras plataformas reconocidas, y la plataforma importa el video. Usa solo videos tuyos o que tengas permiso para usar."],
  ["¿Dónde quedan mis archivos?", "En el almacenamiento privado de tu instalación. Solo tu cuenta puede verlos o descargarlos."],
];

export default function Home() {
  return (
    <main className="site-shell">
      <SmoothHashNavigation />
      <header className="site-header">
        <div className="site-container site-header-inner">
          <Link href="/" className="brand" aria-label="Clip IA, inicio"><span className="brand-mark"><span /></span><span>clip<span className="brand-accent">ia</span></span></Link>
          <nav className="site-nav" aria-label="Navegación principal">
            <a href="#herramientas">Herramientas</a>
            <a href="#crear">Qué puedes crear</a>
            <a href="#como-funciona">Cómo funciona</a>
            <a href="#preguntas">Preguntas</a>
          </nav>
          <div className="header-actions">
            <Link className="text-link" href="/login">Iniciar sesión</Link>
            <Link className="button button-primary button-small" href="/dashboard">Empieza gratis</Link>
          </div>
        </div>
      </header>

      <div className="site-container">
        <section className="hero">
          <span className="pill-badge"><span className="eyebrow-dot" /> Plataforma de video con IA</span>
          <h1>Tus videos largos, convertidos en <span className="gradient-text">clips listos para redes</span></h1>
          <HeroRotator />
          <div className="hero-actions">
            <Link className="button button-primary button-large" href="/dashboard">Empieza a crear</Link>
            <span className="hero-note">Funciona en tu equipo · tus archivos son privados</span>
          </div>
        </section>

        <div className="upload-showcase">
          <div className="showcase-stage">
            <div className="showcase-bar"><span>Sube un video y obtén clips en minutos</span><Link href="/dashboard" aria-label="Subir un video">→</Link></div>
            <div className="showcase-clips" aria-hidden="true">
              {showcase.slice(0, 6).map((item, index) => <div className="mini-clip" key={item.tag} style={{ background: item.bg, ["--lift" as string]: `${[-6, 4, -14, -2, 8, -8][index]}px` }}><b>{[94, 88, 91, 79, 85, 82][index]}</b><i /></div>)}
            </div>
          </div>
        </div>

        <section className="section" id="herramientas">
          <div className="section-heading"><span className="eyebrow">Herramientas</span><h2>Todo lo que necesitas para pasar de un video largo a contenido corto</h2></div>
          <ToolTabs />
        </section>

        <section className="section" id="crear">
          <div className="section-heading"><span className="eyebrow">Qué puedes crear</span><h2>Clips verticales para cualquier tipo de contenido</h2><p>Ejemplos ilustrativos del formato: vertical 9:16, subtítulos grandes y la palabra activa resaltada.</p></div>
          <div className="create-rail">
            {showcase.map((item) => <div className="create-card" key={item.tag} style={{ ["--card-bg" as string]: item.bg }}><span className="create-tag">{item.tag}</span><span className="create-caption">{item.caption}</span></div>)}
          </div>
        </section>

        <section className="section">
          <div className="section-heading"><span className="eyebrow">Para cada equipo</span><h2>Hecho para quienes publican todos los días</h2></div>
          <div className="team-grid">{teams.map(([icon, title, text]) => <article className="team-card" key={title}><span aria-hidden="true">{icon}</span><h3>{title}</h3><p>{text}</p></article>)}</div>
        </section>

        <section className="section" id="como-funciona">
          <div className="section-heading"><span className="eyebrow">Cómo funciona</span><h2>Tres pasos, sin editor de video</h2></div>
          <div className="steps-grid">{steps.map(([title, text], index) => <article className="step-card" key={title}><span className="step-number">{index + 1}</span><h3>{title}</h3><p>{text}</p></article>)}</div>
        </section>

        <section className="section" id="preguntas">
          <div className="section-heading"><span className="eyebrow">Preguntas frecuentes</span><h2>Lo que suelen preguntar</h2></div>
          <div className="faq-list">{faqs.map(([question, answer]) => <details key={question}><summary>{question}</summary><p>{answer}</p></details>)}</div>
        </section>

        <section className="final-cta">
          <h2>Crea más. Edita menos. <span className="gradient-text">Publica en todas partes.</span></h2>
          <p>Convierte cada grabación larga en clips, transcripciones y subtítulos listos para tus redes.</p>
          <Link className="button button-primary button-large" href="/dashboard">Empieza a crear</Link>
        </section>
      </div>

      <footer className="site-footer">
        <div className="site-container site-footer-inner">
          <Link href="/" className="brand"><span className="brand-mark"><span /></span><span>clip<span className="brand-accent">ia</span></span></Link>
          <span>Clips verticales con IA, en tu propio equipo.</span>
          <nav><Link href="/login">Iniciar sesión</Link></nav>
        </div>
      </footer>
    </main>
  );
}
