import { runIsLongLived, runWillServeTraffic } from "nodefony";
import type { IKernel } from "nodefony";

/**
 * Chiffrement réversible de secrets au repos — la brique vit au CŒUR
 * (`nodefony`, `runtime/secretCipher.ts`), partagée avec les modules qui ne
 * dépendent pas de security (jeton de désinscription de `@nodefony/notification`).
 * Réexportée ici pour que les imports de security et de ses consommateurs ne
 * bougent pas.
 */
export {
  deriveKey,
  encryptSecret,
  decryptSecret,
  generateEphemeralKey,
} from "nodefony";
export type { IKeyDerivation } from "nodefony";

/**
 * Sévérité de l'alerte « clé de chiffrement au repos absente » — selon que le run SERT.
 *
 * L'alerte protège un run qui TRAVAILLE dans la durée : un serveur, ou un démon
 * console (consommateur de file qui envoie des webhooks) — sans clé, un secret
 * écrit en base serait illisible au redémarrage suivant ou sur un autre
 * exemplaire, et en production la brique est coupée. Un run PONCTUEL — une
 * commande console, et d'abord `security:secrets`, qui fabrique justement ces
 * clés — n'emploie pas la brique : l'alerte y serait fausse, et apprendrait à
 * ignorer `CRITIC`. Elle descend alors en `DEBUG`, sans rien changer à la clé
 * rendue — le démarrage ne dépend jamais de ce choix.
 *
 * @param kernel - le kernel courant (son profil d'exécution et sa commande).
 * @param severity - la sévérité due quand le run sert ou dure.
 * @returns `severity` si le run sert du trafic ou reste vivant, `DEBUG` sinon.
 */
export function missingKeySeverity(
  kernel: Pick<IKernel, "runProfile" | "command"> | null,
  severity: "CRITIC" | "WARNING",
): "CRITIC" | "WARNING" | "DEBUG" {
  const profile = kernel?.runProfile;
  const command = kernel?.command;
  return runWillServeTraffic(profile, command) ||
    runIsLongLived(profile, command)
    ? severity
    : "DEBUG";
}
