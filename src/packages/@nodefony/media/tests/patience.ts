/**
 * Les PATIENCES des bancs : des bornes de vie, jamais des critères.
 *
 * POURQUOI — le délai d'un test (vitest : 5 s par défaut) et celui d'une
 * attente (« jusqu'à la première image ») se comptent à l'horloge murale :
 * ils mesurent le code ET la machine. Sur une machine saturée (deux ou trois
 * suites en parallèle : charge 300 à 500 sur ce Mac, mesuré le 22/12), le même
 * calcul de 0,5 s en met plus de 5, la même compilation de 8 s plus de 60, et
 * Chrome ne répond pas à sa première commande en 60 s. Le banc rougissait
 * sans que rien de ce qu'il garde n'ait changé : un rouge de charge est un
 * défaut du banc.
 *
 * COMMENT — un délai n'a qu'un rôle : ne pas attendre toujours un test bloqué.
 * Il est donc NOMMÉ, le même pour tous les bancs, et assez large pour que
 * seul un blocage l'atteigne. Ce qu'un banc JUGE ne passe jamais par lui :
 * - une justesse (octets, niveaux, événements, comptes) est jugée toujours ;
 * - un coût se mesure au temps de processeur du fil (`cpuMs`), que la
 *   charge des autres processus n'allonge pas, ou par comparaison ;
 * - un critère de TEMPS RÉEL (cadence, première image, saut d'un rendu qui
 *   tourne) passe par le témoin de charge (`machineWitness.ts`) : tenu
 *   machine libre, dit « NON JUGÉ » sinon.
 *
 * Les attentes s'emboîtent, la plus courte d'abord, pour que l'erreur dise
 * CE qui était attendu : attente dans la page ({@link WAIT_MS}) < évaluation
 * ({@link RUN_MS}) < test ou préparation ({@link LIFE_MS}).
 *
 * Ce fichier n'est pas un test (`*.test.ts`) : vitest ne le ramasse pas.
 */

/** Une attente dans la page (un événement, une condition) : au-delà, elle dit ce qui manque. */
export const WAIT_MS = 60_000;
/** Une évaluation dans la page, qui enchaîne plusieurs attentes. */
export const RUN_MS = 240_000;
/** Le premier mot de Chrome après son lancement (le processus démarre, sous charge). */
export const LAUNCH_MS = 240_000;
/** La vie d'un test ou d'une préparation (`beforeAll`) : seul un blocage l'atteint. */
export const LIFE_MS = 600_000;
/** L'option de vitest qui pose {@link LIFE_MS} sur un test, un `describe` ou un `beforeAll`. */
export const LIFE = { timeout: LIFE_MS } as const;

/**
 * Le temps de processeur consommé par CE fil, en ms (utilisateur + système).
 * Pour comparer deux coûts : un fil préempté par une autre charge n'y compte
 * pas son attente, là où `performance.now()` la compte toute.
 */
export function cpuMs(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}
