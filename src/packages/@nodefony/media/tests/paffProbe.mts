// Juge chaque segment vidéo d'un direct en cours : codé en trames (PAFF) ou
// non, par la même fonction que le serveur (liveFieldCoded). Le dossier est
// celui du direct : <tmpdir de node>/nodefony-fbxtv/<chaîne>-<qualité>.
//   npx tsx frontend/src/tests/paffProbe.mts <dossier du direct> <secondes>
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { liveFieldCoded } from "../src/server/index.ts";

const [dir = "", secs = "60"] = process.argv.slice(2);
const seen = new Set<string>();
const t0 = Date.now();
let init: Uint8Array | null = null;
while (Date.now() - t0 < Number(secs) * 1000) {
  init ??= await readFile(join(dir, "init.mp4")).catch(() => null);
  const names = (await readdir(dir).catch(() => [] as string[]))
    .filter((f) => /^seg_\d{5}\.m4s$/.test(f))
    // oxlint-disable-next-line no-array-sort -- trie la copie que filter() vient de rendre ; script .mts hors tsconfig (pas de lib ES2023 pour toSorted)
    .sort();
  // Le dernier peut être en cours d'écriture : on le laisse au tour suivant.
  for (const f of names.slice(0, -1)) {
    if (seen.has(f) || init === null) continue;
    seen.add(f);
    const seg = await readFile(join(dir, f)).catch(() => null);
    if (seg === null) continue;
    console.log(
      ((Date.now() - t0) / 1000).toFixed(0) + "s",
      f,
      seg.length,
      "octets",
      "PAFF:",
      liveFieldCoded(seg, init),
    );
  }
  await sleep(1000);
}
