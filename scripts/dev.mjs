// "npm run dev": starts the web and the video worker together, so the platform is never up without its worker.
// The worker restarts if it stops; if another worker is already running (e.g. one started by "Iniciar Clip IA")
// it waits and takes over only when that one goes away.
// On Windows it first makes sure the local PostgreSQL is running, through the same hidden watcher that
// "Iniciar Clip IA" starts (scripts/run-db.cmd), and applies pending migrations.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const BUSY = 3;
let stopping = false;
const children = new Set();
const projectDir = resolve(import.meta.dirname, "..");

function start(label, command, args) {
  const child = spawn(command, args, { stdio: "inherit", shell: process.platform === "win32" });
  children.add(child);
  child.on("exit", (code) => {
    children.delete(child);
    if (stopping) return;
    if (label === "web") { console.log("[clip-ia] La web se detuvo."); shutdown(code ?? 1); return; }
    const wait = code === BUSY ? 60_000 : 5_000;
    if (code !== BUSY) console.log(`[clip-ia] El procesador de videos se detuvo (código ${code}); se reinicia en ${wait / 1000} s.`);
    setTimeout(() => { if (!stopping) startWorker(); }, wait);
  });
}

// The web dev server reloads edited modules automatically; the worker does not. Keep its dependency graph
// watched too, or it can render with stale tracking code while the editor and API already use newer code.
const startWorker = () => start("worker", "node", ["--watch", "--env-file=.env", "--conditions=react-server", "--import", "tsx", "src/worker/index.ts"]);

function shutdown(code = 0) {
  stopping = true;
  for (const child of children) child.kill();
  setTimeout(() => process.exit(code), 500);
}

// stdin is closed on purpose: with a piped stdin, powershell -Command waits for input forever.
const powershell = (command) => execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 }).trim();

/** Starts the hidden database watcher unless one is already running; it starts PostgreSQL within seconds. */
async function ensureDatabase() {
  const pgBin = join(process.env.LOCALAPPDATA ?? "", "clip-ia", "pgsql", "bin");
  if (process.platform !== "win32" || !existsSync(join(pgBin, "pg_isready.exe"))) return;
  const ready = () => spawnSync(join(pgBin, "pg_isready.exe"), ["-q", "-h", "127.0.0.1", "-p", "5432"], { windowsHide: true }).status === 0;
  try {
    // Only real cmd windows count: this very PowerShell command also contains "run-db.cmd" in its command line.
    const watchers = powershell("@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cmd.exe' -and $_.CommandLine -like '*run-db.cmd*' }).Count");
    if (watchers === "0") {
      console.log("[clip-ia] Iniciando la base de datos y su vigilante…");
      const script = join(projectDir, "scripts", "run-db.cmd").replace(/'/g, "''");
      // Start-Process gives the watcher its own hidden console, so it keeps running when this window closes (as when
      // "Iniciar Clip IA" starts it). No pipes: a piped stdin makes PowerShell wait; "detached" stops it from running.
      spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", `Start-Process -WindowStyle Hidden -WorkingDirectory '${projectDir.replace(/'/g, "''")}' -FilePath '${script}'`], { stdio: "ignore", windowsHide: true });
    }
  } catch {
    console.log("[clip-ia] No se pudo revisar el vigilante de la base de datos; si la web no conecta, abre «Iniciar Clip IA».");
  }
  // After an unclean shutdown PostgreSQL first runs a short recovery; wait until it accepts connections.
  for (let second = 0; second < 120 && !ready(); second += 2) await new Promise((done) => setTimeout(done, 2_000));
  if (!ready()) { console.log("[clip-ia] PostgreSQL no respondió. Revisa %LOCALAPPDATA%\\clip-ia\\postgres.log."); return; }
  const migrate = spawnSync("node", ["--env-file=.env", "node_modules/drizzle-kit/bin.cjs", "migrate"], { cwd: projectDir, windowsHide: true, encoding: "utf8" });
  if (migrate.status !== 0) console.log("[clip-ia] Las migraciones fallaron:", (migrate.stderr || migrate.stdout).slice(-500));
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
await ensureDatabase();
start("web", "npx", ["next", "dev", "-p", "3100", "-H", "127.0.0.1", "--no-server-fast-refresh"]);
startWorker();
