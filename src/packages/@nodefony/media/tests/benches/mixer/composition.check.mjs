/**
 * Le banc « composition », côté lanceur : relit par ffmpeg la prise déposée —
 * la couleur de chaque case aux instants donnés par la page, et aucune image
 * noire du début à la fin.
 */
import { execFileSync } from "node:child_process";

const W = 1920;
const run = (args) =>
  execFileSync("ffmpeg", ["-v", "error", ...args], {
    maxBuffer: 512 * 1024 * 1024,
  });

export function checkComposition(dir, result) {
  if (typeof result !== "object" || result?.verifier === undefined) return null;
  const file = `${dir}/${result.fichier}`;
  const cases = result.verifier.map(({ t, name, points }) => {
    const raw = run([
      "-ss",
      String(t),
      "-i",
      file,
      "-frames:v",
      "1",
      // La matrice écrite dans le fichier, que ffmpeg ne suit pas toujours seul.
      "-vf",
      "scale=in_color_matrix=bt709",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-",
    ]);
    // L'écart permis : celui d'un H.264 à 8 Mb/s sur un aplat, matrice comprise.
    const gaps = points.map(({ x, y, rgb }) =>
      Math.max(...rgb.map((v, k) => Math.abs(raw[(y * W + x) * 3 + k] - v))),
    );
    return { t, name, ecarts: gaps, ok: gaps.every((g) => g <= 16) };
  });
  const small = run([
    "-i",
    file,
    "-vf",
    "scale=32:18",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "gray",
    "-",
  ]);
  const means = [];
  for (let i = 0; i + 576 <= small.length; i += 576) {
    let sum = 0;
    for (let k = i; k < i + 576; k++) sum += small[k];
    means.push(Math.round(sum / 576));
  }
  const darkest = Math.min(...means);
  return {
    ok: cases.every((c) => c.ok) && darkest > 20,
    cases,
    images: means.length,
    moyenneLaPlusSombre: darkest,
  };
}
