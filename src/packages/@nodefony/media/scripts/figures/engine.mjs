/**
 * Où sont les deux choses que ces scripts ne portent pas : le moteur Apache ECharts du dépôt
 * nodefony-core (importé, jamais copié) et le dossier des images de la documentation.
 *
 * Le moteur se cherche en remontant les dossiers, puis dans un dépôt `nodefony-core` voisin ;
 * NODEFONY_CORE=/chemin/vers/nodefony-core l'impose.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ENGINE = ".claude/skills/nodefony-html-report/lib/echarts.mjs";

function* candidates() {
  if (process.env.NODEFONY_CORE) yield process.env.NODEFONY_CORE;
  for (let dir = here; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    yield dir;
    yield path.join(dir, "nodefony-core");
  }
}

/** Le chemin du moteur de courbes, ou `null` : sans lui, seules les planches se rendent. */
export const enginePath =
  [...candidates()]
    .map((dir) => path.join(dir, ENGINE))
    .find((file) => existsSync(file)) ?? null;

/** Le dossier des images, à côté des pages. */
export const imagesDir =
  ["../docs/images", "../../docs/images"]
    .map((dir) => path.resolve(here, dir))
    .find((dir) => existsSync(dir)) ?? path.resolve(here, "../docs/images");
