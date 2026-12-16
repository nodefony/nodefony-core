import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Répertoire courant des hôtes de fixture — HORS du dépôt.
 *
 * `nodefony stop` rattache à un projet tout hôte porté qui travaille SOUS sa
 * racine (`devProcess.ts#splitByProject`). Un hôte de test posé dans le dépôt
 * était donc abattu par le `stop` qu'un autre fichier lance depuis la racine
 * (`CliIntegration.test.ts`, filet `NF_RUN_CLI_BOOT=1`) : vécu sur la forge, le
 * test d'arrêt forcé trouvait mort l'hôte qu'il attendait figé, et le teneur
 * tué net (#1314) attendait sans fin le `ready` d'un hôte déjà abattu. Seule
 * source de cette règle pour tous les bancs d'hôtes portés ;
 * {@link assertOutsideRepository} la fait respecter.
 */
export const HELD_HOST_CWD = os.tmpdir();

/** Racine du dépôt, déduite de l'emplacement de ce fichier. */
const REPOSITORY_ROOT = fileURLToPath(
  new URL("../../../../../../", import.meta.url),
);

/**
 * Refuse qu'un hôte de fixture serve depuis un dossier du dépôt.
 *
 * Appelée par chaque hôte de fixture AVANT de servir : un lanceur qui oublie
 * {@link HELD_HOST_CWD} produit alors un échec immédiat qui nomme la cause, au
 * lieu d'un hôte abattu au hasard par un `nodefony stop` voisin — un test
 * instable dont rien ne dit l'origine.
 *
 * @param cwd - dossier courant à juger ; celui du process par défaut.
 * @throws Quand `cwd` est la racine du dépôt ou l'un de ses sous-dossiers.
 */
export function assertOutsideRepository(cwd: string = process.cwd()): void {
  const relative = path.relative(
    realpathSync(REPOSITORY_ROOT),
    realpathSync(cwd),
  );
  const inside =
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative));
  if (inside) {
    throw new Error(
      `hôte de fixture lancé dans le dépôt (${cwd}) : un \`nodefony stop\` voisin l'abattrait — lancer avec cwd: HELD_HOST_CWD (fixtures/held/hostCwd.ts)`,
    );
  }
}
