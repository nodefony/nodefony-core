/// <reference types="node" />
/**
 * Avant CHAQUE fichier de la suite de charge : attendre des ports éphémères
 * libres (#1167). La garde vit ici, pour toute la famille, et non dans un
 * banc : c'est l'enchaînement des fichiers qui épuise la plage — sous Windows,
 * `memory.test.ts` en laissait 70 % en `TIME_WAIT` au banc suivant.
 *
 * 4 000 ports : le double du plus gros besoin d'un fichier (≈ 1 750
 * connexions pour `ws-connections-load.test.ts`), parce que l'allocateur de
 * Windows heurte les tuples en `TIME_WAIT` avant que la plage soit pleine.
 * Sous Linux et macOS, la plage est libre bien au-delà : aucune attente.
 */
import { waitForPortHeadroom } from "../helpers/tcpPressure.js";

const PORT = 5152;
const NEEDED = 4_000;

beforeAll(async () => {
  console.log(await waitForPortHeadroom(PORT, NEEDED));
}, 160_000);
