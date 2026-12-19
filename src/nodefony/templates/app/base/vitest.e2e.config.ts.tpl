import { E2E_RUNTIME_STATE_DIR } from "nodefony/testing";
import { defineConfig } from "vitest/config";

// Le serveur de la suite publie son état dans SON dossier, jamais dans celui du
// serveur de développement : les deux tournent ensemble, et chaque lecteur
// (`runningAppPort`, le lanceur, l'arrêt) lit l'état du serveur que cet
// environnement désigne. Posé ici, avant le décor et les fichiers de test, qui
// en héritent tous — une seule place, rien à recopier.
process.env.NF_RUNTIME_STATE_DIR = E2E_RUNTIME_STATE_DIR;

/**
 * Config Vitest des tests E2E — la SEULE porte vers les tests à boot réel
 * (exclus de `vitest.config.ts`). L'invoquer, c'est vouloir un boot réel :
 * `npm run test:e2e` (le build précède — un serveur spawné valide le DIST). Elle
 * tourne à côté de `nodefony development`, sans l'arrêter.
 *
 * L'application est démarrée UNE fois par `tests/e2e.setup.ts`, pas par chaque
 * fichier : `create entity` ajoute un fichier E2E par ressource, et un
 * démarrage par fichier rendrait la suite inutilisable.
 *
 * Les ressources posées dans un MODULE local sont ramassées ici aussi, et c'est
 * la seule place possible : un module ne démarre pas seul, ses routes ne
 * répondent que servies par l'application qui le charge. Sa suite unitaire les
 * exclut donc, et c'est ce serveur-ci qui les sert.
 *
 * `fileParallelism: false` : tous les fichiers parlent au MÊME serveur. En
 * parallèle, deux fichiers qui créent puis comptent des enregistrements se
 * verraient mutuellement — les listes paginées deviendraient instables.
 *
 * Timeouts larges : un `nodefony production --detach --wait` compile puis
 * sonde la readiness — c'est un vrai démarrage, pas un test unitaire.
 */
export default defineConfig({
  test: {
    include: [
      "tests/e2e.test.ts",
      "tests/**/*.e2e.test.ts",
      "modules/*/tests/**/*.e2e.test.ts",
    ],
    globalSetup: ["tests/e2e.setup.ts"],
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
  oxc: {
    decorator: { legacy: true, emitDecoratorMetadata: false },
  },
});
