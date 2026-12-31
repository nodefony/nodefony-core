/**
 * Le moteur de courbes du core, vu d'ici : ses noms sont français, ceux de ces scripts sont anglais.
 * C'est le seul fichier qui lit le moteur ; les courbes passent par lui.
 */
import { pathToFileURL } from "node:url";
import { enginePath } from "./engine.mjs";

if (enginePath === null)
  throw new Error("moteur de courbes introuvable : régler NODEFONY_CORE");
const engine = await import(pathToFileURL(enginePath).href);

/** Les couleurs des séries, la police, et les tons de chaque thème du moteur. */
export const PALETTE = engine.PALETTE;
export const FONT = engine.POLICE;
export const THEMES = engine.THEMES;
/** Le nom que le moteur donne à chaque thème des images. */
export const THEME_OF = { light: "clair", dark: "sombre" };
/** Un entier écrit par le moteur, séparateur de milliers compris. */
export const formatNumber = engine.nombre;

/** Rend une option ECharts en SVG. `theme` est un nom du moteur (THEME_OF). */
export const render = (option, { width, height, theme, title, desc }) =>
  engine.rendre(
    option,
    Object.fromEntries([
      ["largeur", width],
      ["hauteur", height],
      ["theme", theme],
      ["titre", title],
      ["desc", desc],
    ]),
  );
