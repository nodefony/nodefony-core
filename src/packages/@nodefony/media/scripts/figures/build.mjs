#!/usr/bin/env node
/**
 * Produit TOUTES les images de la documentation média, d'une seule commande :
 *
 * @usage npx tsx <chemin>/build.mjs — écrit docs/images/*.svg (clair et sombre)
 *
 * Les planches (figures.mjs, binaural-plates.mjs, wave.mjs) sont du calcul pur. Les courbes
 * (binaural-charts.mjs, desk-charts.mjs) passent par le moteur Apache ECharts du core, que
 * engine.mjs retrouve. Celles de la console lisent la lib (lib.mjs), en TypeScript : d'où tsx.
 *
 * Noms : <nom>.light.svg et <nom>.dark.svg. Une image dont le texte change avec la langue (G et D,
 * la virgule de « 1,2 m », les mots d'une courbe) sort en <nom>-fr et <nom>-en, titre et description
 * internes dans la langue du fichier. Une image sans rien à traduire n'a ni langue, ni titre interne :
 * sa description est celle que la page écrit.
 *
 * Le test docImages.test.ts rejoue ce rendu et échoue si une image du dossier en a dévié.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { enginePath, imagesDir } from "./engine.mjs";
import { PLATES } from "./binaural-plates.mjs";
import { images as wavePlates } from "./wave.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export { imagesDir };
/** Vrai si le moteur de courbes du core est là : sans lui, seules les planches se rendent. */
export const engineAvailable = enginePath !== null;

/** Titre et description des planches qui existent en anglais. */
const ENGLISH = {
  "two-ears": [
    "A source to the right of a head seen from above: the sound reaches the right ear directly and bends round the skull to the left ear",
    "Scale drawing on a 5 cm grid. Circular wavefronts, one every 5 cm, leave a source 30 cm to the right. A solid line goes straight to the right ear; a dashed line follows the skull to the left ear. Behind the head the wavefronts are dotted: that is its shadow.",
  ],
  "inside-or-around": [
    "Two heads wearing headphones: sounds inside the head, then around the head",
    "On the left, three sounds sit in a line inside the head, between the ears. On the right, five sounds are spread on a circle around the head.",
  ],
  measurement: [
    "A dummy head on a turning stand, at the centre of an arc of loudspeakers 1.2 m away, seen from the side",
    "Twelve loudspeakers sit on the arc, from 75° below the horizon to straight above. The one at ear height is filled; an arrow runs from it to the head, dimensioned 1.2 m. A curved arrow round the stand shows that the head turns.",
  ],
  "top-view": [
    "A source at 60° on a protractor, around a head seen from above",
    "The protractor is marked every 5°, from −180° to 180°, 0° in front and positive angles to the right. The source is at 60°: the right ear sees it, the sound bends round the head to reach the left ear.",
  ],
  when: [
    "Binaural: yes on headphones, no on loudspeakers; one mix, two outputs",
    "On headphones each ear receives only its own channel. In front of two loudspeakers each ear also receives the opposite loudspeaker: these crossed paths are red. Below, one mix feeds five loudspeakers and a pair of headphones.",
  ],
  listening: [
    "Headphones the right way round, then four scenes to listen to",
    "At the top, a head seen from above wearing headphones, left side on the left ear. Below, four top views: one source in front; one source turning; five sources in an arc in front; seven loudspeakers around the head, the scene turning.",
  ],
  "dummy-head": [
    "The dummy head from the front, in profile and in section: a microphone behind each pinna",
    "Front view, 180 mm wide and 280 mm high; profile, 220 mm deep; section A–A at ear height seen from above, with one ear magnified: pinna, short canal, microphone capsule. The inside is a sketch of the principle.",
  ],
};

const escapeXml = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const NAMING =
  /<title[^>]*>[\s\S]*?<\/title>\s*(?:<desc[^>]*>[\s\S]*?<\/desc>)?/;
/** Retire le titre et la description internes : l'image n'a pas de langue. */
const unnamed = (svg) =>
  svg.replace(NAMING, "").replace(/ aria-labelledby="[^"]*"/, "");
/** Remplace le titre et la description internes. */
const renamed = (svg, [title, desc]) =>
  svg
    .replace(
      /(<title[^>]*>)[\s\S]*?(<\/title>)/,
      (_, a, b) => a + escapeXml(title) + b,
    )
    .replace(
      /(<desc[^>]*>)[\s\S]*?(<\/desc>)/,
      (_, a, b) => a + escapeXml(desc) + b,
    );

/** Les planches : nom du fichier → SVG. Calcul pur. */
export function renderPlates() {
  const images = new Map();
  for (const [name, svg] of wavePlates) images.set(name, unnamed(svg));
  for (const [name, draw] of Object.entries(PLATES))
    for (const theme of ["light", "dark"]) {
      const fr = draw(theme, "fr").svg,
        en = draw(theme, "en").svg;
      if (unnamed(fr) === unnamed(en)) {
        images.set("binaural-" + name + "." + theme + ".svg", unnamed(fr));
        continue;
      }
      if (!(name in ENGLISH))
        throw new Error(
          "la planche « " +
            name +
            " » change avec la langue : il lui faut un titre anglais",
        );
      images.set("binaural-" + name + "-fr." + theme + ".svg", fr);
      images.set(
        "binaural-" + name + "-en." + theme + ".svg",
        renamed(en, ENGLISH[name]),
      );
    }
  return images;
}

/** Les courbes que les pages ne montrent pas : rendues par binaural-charts.mjs, non écrites. */
const SHELVED = /^binaural-(map|ear-cues)-/;

/** Les courbes : nom du fichier → SVG. Demande le moteur du core. */
export async function renderCharts() {
  const binaural = await import(
    pathToFileURL(path.join(here, "./binaural-charts.mjs")).href
  );
  // Ces courbes lisent la lib, en TypeScript : tsx, ou vitest.
  const desk = await import(
    pathToFileURL(path.join(here, "./desk-charts.mjs")).href
  );
  return new Map([
    ...[...binaural.images].filter(([name]) => !SHELVED.test(name)),
    ...desk.images,
  ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!engineAvailable)
    throw new Error("moteur de courbes introuvable : régler NODEFONY_CORE");
  const images = new Map([...renderPlates(), ...(await renderCharts())]);
  await mkdir(imagesDir, { recursive: true });
  let bytes = 0;
  for (const [name, svg] of images) {
    await writeFile(path.join(imagesDir, name), svg);
    bytes += Buffer.byteLength(svg);
  }
  console.log(
    images.size +
      " images, " +
      Math.round(bytes / 1024) +
      " Ko, dans " +
      path.relative(process.cwd(), imagesDir),
  );
}
