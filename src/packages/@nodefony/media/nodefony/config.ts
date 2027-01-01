/**
 * La configuration des deux services de `nodefony/` : le schéma Zod est la
 * source unique des défauts. Le module d'accueil le pose sous les clés `live`
 * et `recordings` de sa propre configuration ; les services lisent ces deux
 * clés dans `module.options`.
 */
import { z } from "zod";

const ms = (value: number, text: string) =>
  z.number().int().positive().default(value).describe(text);

/** Le direct ({@link MediaLiveService}). Chaque durée se règle aussi par groupe. */
export const mediaLiveConfigSchema = z.strictObject({
  maxLives: z
    .number()
    .int()
    .positive()
    .default(8)
    .describe("Directs ouverts à la fois, tous groupes compris."),
  graceMs: ms(
    20_000,
    "Sans aucune requête depuis ce délai, un direct s'arrête (ms).",
  ),
  freshMs: ms(
    6_000,
    "Un spectateur silencieux depuis ce délai ne retient plus sa place : " +
      "quand elles sont toutes prises, son direct est fermé pour le suivant (ms).",
  ),
  openingMs: ms(
    25_000,
    "Un producteur sans premier segment après ce délai est relancé (ms).",
  ),
  silentMs: ms(
    5_000,
    "Plus AUCUNE liste n'avance depuis ce délai : le producteur est relancé (ms). " +
      "Jamais moins que ce que la durée de ses segments autorise.",
  ),
  stallMs: ms(
    12_000,
    "La liste principale n'avance plus, les autres oui : relancé après ce délai (ms).",
  ),
  maxFailures: z
    .number()
    .int()
    .nonnegative()
    .default(4)
    .describe("Échecs de suite tolérés ; au suivant, le direct est abandonné."),
  restartDelayMs: ms(
    1_000,
    "Attente avant une relance, multipliée par le nombre d'échecs de suite (ms).",
  ),
  stopMs: ms(
    5_000,
    "Attente au plus de l'arrêt d'un producteur avant d'ouvrir le suivant (ms).",
  ),
  tickMs: ms(2_000, "Intervalle de surveillance des directs ouverts (ms)."),
  readySegments: z
    .number()
    .int()
    .positive()
    .default(2)
    .describe("Segments exigés avant la première réponse."),
  readyMs: ms(20_000, "Attente au plus de cette première réponse (ms)."),
  pollMs: ms(250, "Intervalle de relecture pendant cette attente (ms)."),
});

/** Les enregistrements ({@link MediaRecordingsService}) : défauts de chaque bibliothèque. */
export const mediaRecordingsConfigSchema = z.strictObject({
  segmentMs: ms(6_000, "Durée visée d'un segment (ms)."),
  firstSegmentMs: ms(
    2_000,
    "Durée visée du premier segment : court, l'image vient plus vite (ms).",
  ),
  keep: z
    .number()
    .int()
    .positive()
    .default(4)
    .describe("Relectures gardées ouvertes, par bibliothèque."),
  prefetch: z
    .boolean()
    .default(true)
    .describe("Lire d'avance le segment suivant."),
});

/** La configuration du direct, défauts posés. */
export type IMediaLiveConfig = z.output<typeof mediaLiveConfigSchema>;
/** La configuration des enregistrements, défauts posés. */
export type IMediaRecordingsConfig = z.output<
  typeof mediaRecordingsConfigSchema
>;
