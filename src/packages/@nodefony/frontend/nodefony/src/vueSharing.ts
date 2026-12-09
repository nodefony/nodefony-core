import { findInstalledPackage } from "./installedPackage";

/**
 * Première version de rolldown dont oxc n'applique plus le rafraîchissement
 * React hors JSX — celle que porte vite 8.4.2. En deçà, un composant Vue servi
 * par l'instance de React reçoit `$RefreshSig$()` et la page meurt
 * (`isolationGroups.ts#isolationGroup`).
 */
export const VUE_SHARING_MIN_ROLLDOWN = "1.4.0";

/**
 * Verdict : Vue peut-il partager l'instance Vite `default` avec React ?
 */
export interface IVueSharingVerdict {
  /** `true` : `vue3` rejoint la famille `default`. */
  readonly shared: boolean;
  /** Motif lisible, affiché au démarrage. */
  readonly reason: string;
}

/**
 * Dit si une version atteint un minimum, à la façon de semver : une pré-version
 * (`1.4.0-rc.1`) reste EN DEÇÀ de sa version finale.
 *
 * @param version - la version installée.
 * @param minimum - la version minimale, `X.Y.Z` sans pré-version.
 * @returns `false` aussi pour une version qu'on ne sait pas lire.
 */
export function versionAtLeast(version: string, minimum: string): boolean {
  const have = /^(\d+)\.(\d+)\.(\d+)(-)?/.exec(version);
  const want = /^(\d+)\.(\d+)\.(\d+)$/.exec(minimum);
  if (have === null || want === null) return false;
  for (let i = 1; i <= 3; i++) {
    const delta = Number(have[i]) - Number(want[i]);
    if (delta !== 0) return delta > 0;
  }
  return have[4] === undefined;
}

/**
 * Juge le partage de Vue sur les versions INSTALLÉES — règle pure, le relevé
 * vient de {@link detectVueSharing}.
 *
 * Seul rolldown décide : c'est lui qui porte oxc, et donc l'injection.
 * Le correctif amont de `@vitejs/plugin-vue` (vitejs/vite-plugin-vue#814)
 * n'entre pas dans la règle tant qu'aucune version publiée ne le porte : un
 * seuil inventé lèverait l'isolation sur une version qui ne corrige rien.
 *
 * @param vite - version de vite chargée par l'hôte, `null` si introuvable.
 * @param rolldown - version de rolldown résolue depuis CE vite, `null` si
 *   introuvable.
 * @returns le verdict et son motif.
 */
export function judgeVueSharing(
  vite: string | null,
  rolldown: string | null,
): IVueSharingVerdict {
  if (rolldown === null) {
    return {
      shared: false,
      reason: `Vue garde son propre process Vite : aucune version de rolldown lisible depuis vite ${vite ?? "(introuvable)"}`,
    };
  }
  if (versionAtLeast(rolldown, VUE_SHARING_MIN_ROLLDOWN)) {
    return {
      shared: true,
      reason: `Vue partage l'instance Vite de React : rolldown ${rolldown} n'injecte plus le rafraîchissement React dans ses composants`,
    };
  }
  return {
    shared: false,
    reason: `Vue garde son propre process Vite : rolldown ${rolldown} (vite ${vite ?? "?"}) injecte le rafraîchissement React dans ses composants — corrigé à partir de rolldown ${VUE_SHARING_MIN_ROLLDOWN}, que porte vite 8.4.2 : monter vite le rend partageable`,
  };
}

/**
 * Constate, sur ce qui est installé chez l'APPLICATION, si Vue peut partager
 * l'instance Vite de React : vite tel que l'hôte l'importe, puis rolldown tel
 * que CE vite le résout. Jamais les versions du dépôt du framework — une
 * application générée plus tôt fige un vite plus ancien.
 *
 * @param viteFromDir - le dossier d'où l'hôte importe vite (celui du module
 *   hôte, `viteFamily.ts#VITE_HOST_MODULE`).
 * @returns le verdict et son motif.
 */
export async function detectVueSharing(
  viteFromDir: string,
): Promise<IVueSharingVerdict> {
  const vite = await findInstalledPackage("vite", viteFromDir);
  const rolldown =
    vite === null ? null : await findInstalledPackage("rolldown", vite.dir);
  return judgeVueSharing(vite?.version ?? null, rolldown?.version ?? null);
}
