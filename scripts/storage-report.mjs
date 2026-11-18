import { lstat, readdir, rm } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const varRoot = resolve(projectRoot, "var");
const categories = [
  ["Medios originales y renders", resolve(varRoot, "private-media"), "Se conservan; bórralos desde Clip IA"],
  ["Diagnósticos y fotogramas", resolve(varRoot, "analysis"), "Limpiables con confirmación"],
  ["Modelos locales", resolve(varRoot, "models"), "Se conservan; borrarlos desactiva esos modos"],
];

function formatBytes(value) {
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let amount = value / 1024;
  let unit = units[0];
  for (let index = 1; amount >= 1024 && index < units.length; index += 1) {
    amount /= 1024;
    unit = units[index];
  }
  return `${amount.toFixed(1)} ${unit}`;
}

async function directorySize(target) {
  let total = 0;
  let files = 0;
  async function walk(current) {
    let entries;
    try { entries = await readdir(current, { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        const info = await lstat(path);
        total += info.size;
        files += 1;
      }
    }
  }
  await walk(target);
  return { total, files };
}

console.log("Uso de almacenamiento local (los enlaces simbólicos no se siguen):\n");
for (const [label, path, advice] of categories) {
  const usage = await directorySize(path);
  console.log(`${label.padEnd(34)} ${formatBytes(usage.total).padStart(9)} · ${usage.files} archivos`);
  console.log(`  ${advice}`);
}

if (!process.argv.includes("--clean-analysis")) {
  console.log("\nPara borrar solo var/analysis, ejecuta: npm run storage:clean-analysis");
  process.exit(0);
}

const analysisPath = resolve(varRoot, "analysis");
const analysisRelative = relative(varRoot, analysisPath);
if (dirname(analysisPath) !== varRoot || analysisRelative.startsWith(`..${sep}`) || analysisRelative === "..") {
  throw new Error("La ruta de limpieza no está dentro de var.");
}
const analysisInfo = await lstat(analysisPath).catch((error) => error.code === "ENOENT" ? null : Promise.reject(error));
if (analysisInfo?.isSymbolicLink()) throw new Error("No se limpia var/analysis porque es un enlace simbólico.");
if (!analysisInfo?.isDirectory()) {
  console.log("\nNo existe var/analysis; no hay diagnósticos que limpiar.");
  process.exit(0);
}

const usage = await directorySize(analysisPath);
console.log(`\nSe eliminarán ${usage.files} archivos (${formatBytes(usage.total)}) de var/analysis.`);
console.log("No se tocarán originales, renders ni modelos.");
if (!process.stdin.isTTY) {
  console.error("Limpieza cancelada: ejecútala desde una terminal interactiva y confirma.");
  process.exitCode = 1;
} else {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await input.question("Escribe LIMPIAR ANALISIS para confirmar: ");
    if (answer !== "LIMPIAR ANALISIS") {
      console.log("Limpieza cancelada; no se borró nada.");
    } else {
      await rm(analysisPath, { recursive: true, force: false });
      console.log("Diagnósticos eliminados.");
    }
  } finally {
    input.close();
  }
}
