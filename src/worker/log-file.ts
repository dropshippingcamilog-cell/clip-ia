import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";

// Keeps the worker's messages, and above all why it stopped, in var/logs/worker.log. When the worker runs inside
// "npm run dev" its console lives in a window nobody may be looking at; without this a crash leaves no trace.

const directory = join(process.cwd(), "var", "logs");
const file = join(directory, "worker.log");
const MAX_BYTES = 10 * 1024 * 1024;

function write(level: string, values: unknown[]) {
  try {
    mkdirSync(directory, { recursive: true });
    try { if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.old`); } catch { /* first write */ }
    const text = values.map((value) => (typeof value === "string" ? value : inspect(value, { depth: 4, breakLength: 160 }))).join(" ");
    appendFileSync(file, `[${new Date().toISOString()}] pid ${process.pid} ${level} ${text}\n`);
  } catch { /* logging must never break the worker */ }
}

/** Mirrors console output to the log file and records crashes and exits. Call once, first thing. */
export function keepWorkerLog() {
  for (const level of ["info", "warn", "error", "log"] as const) {
    const original = console[level].bind(console);
    console[level] = (...values: unknown[]) => { original(...values); write(level.toUpperCase(), values); };
  }
  write("START", [`worker starting (node ${process.version})`]);
  process.on("uncaughtException", (error) => {
    write("CRASH", ["uncaught exception:", error]);
    process.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    write("CRASH", ["unhandled promise rejection:", reason]);
    process.exit(1);
  });
  process.on("exit", (code) => write("EXIT", [`exit code ${code}`, `rss ${Math.round(process.memoryUsage().rss / 1024 / 1024)} MB`]));
  // Memory once a minute: a crash after it keeps growing points to running out of memory.
  setInterval(() => {
    const memory = process.memoryUsage();
    write("MEM", [`rss ${Math.round(memory.rss / 1024 / 1024)} MB`, `heap ${Math.round(memory.heapUsed / 1024 / 1024)} MB`]);
  }, 60_000).unref();
}
