import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import {
  gateReporter,
  type GateExpectations,
} from "../../../../scripts/test/vitest/gates.ts";
import { tmpGuard } from "../../../../scripts/test/vitest/tmp-guard.ts";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * Décors que cette passe exige — lus aussi par l'onglet Décors de la console
 * (`scripts/test/lib/testbed.ts`), pour dire quelle suite chaque décor débloque.
 */
export const expectations: GateExpectations = [];

/**
 * Suite LOURDE @nodefony/http (ex-`.mocharc.load.json`) — charge + heap + leak + scopes DI.
 *
 * Contenu : `tests/load/**` (RPS, débit WS, connexions WS) + `tests/http/memory.test.ts`
 * (le GATE mémoire : 1000 GET, 100 crashs, 100 WS, uploads — seuils heap = BLOCKERS).
 * Prérequis : serveur dev UP. À lancer AVANT tout commit touchant Kernel / pipeline /
 * cycle de vie / mémoire (cf CLAUDE.md « RÈGLE ABSOLUE PERF & MÉMOIRE »), pas à chaque
 * non-régression.
 *
 * Chaque fichier attend d'abord des ports éphémères libres
 * (`portHeadroom.setup.ts`, #1167) : sous Windows, les connexions du fichier
 * précédent en gardent la plupart 120 s en `TIME_WAIT`.
 *
 * Séquentiel STRICT (`fileParallelism:false`, un fichier à la fois) : OBLIGATOIRE ici — les deltas
 * de heap serveur et les comptes de scopes ALS seraient corrompus par des requêtes
 * concurrentes inter-fichiers. Timeout 600 s (les bancs de charge montent à 10 min).
 * Le gate mémoire seul : `vitest run --config vitest.load.config.ts nodefony/tests/http/memory.test.ts`.
 */
export default defineConfig({
  test: {
    globals: true,
    // Écrit, jamais laissé au défaut : vitest 5 ACTIVE ce cache, à la RACINE
    // (`node_modules/.vitest-cache`), partagé avec les suites lancées en même
    // temps — un nettoyage concurrent y a fait échouer un démarrage (ENOTEMPTY).
    fsModuleCache: false,
    // Aucune cible d'infra ici (le décor est un serveur, pas une base), mais
    // `NF_GATES_EXPECT` permet à la PASSE d'exiger que le gate mémoire ait
    // réellement tourné. Un serveur injoignable, un fichier renommé, et cette
    // suite rend un vert qui n'a mesuré aucun octet.
    //
    // ⚠️ Le rapport JSON est déclaré ICI et non par `--reporter=json` en ligne
    // de commande : cette option REMPLACE `test.reporters` au lieu de s'y
    // ajouter. Le workflow l'utilisait, et désarmait donc en silence le
    // rapporteur censé le protéger — un job vert, aucune garde chargée.
    // Vérifié : avec `--reporter` en ligne de commande, une attente
    // `NF_GATES_EXPECT` volontairement fausse laisse sortir 0.
    reporters: process.env.CI
      ? [
          "default",
          ["json", { outputFile: "memory-report.json" }],
          gateReporter(expectations),
        ]
      : ["default", gateReporter(expectations)],
    include: [
      "nodefony/tests/load/**/*.test.ts",
      "nodefony/tests/http/memory.test.ts",
    ],
    setupFiles: [
      r("./nodefony/tests/vitest.setup.ts"),
      r("./nodefony/tests/load/portHeadroom.setup.ts"),
    ],
    // Sonde le mode du serveur (route publique /livez) → NF_TEST_ENV, lu
    // par describe.skipIf(IS_PROD_TARGET) pour skipper les tests dev-only en prod.
    // + garde des fichiers reçus en upload : une suite qui poste sans purger fait
    // échouer la passe (uploadResidue.global.ts).
    globalSetup: tmpGuard(
      r("./nodefony/tests/probeServerEnv.global.ts"),
      r("./nodefony/tests/uploadResidue.global.ts"),
    ),
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
  resolve: {
    alias: {
      "@nodefony/mongoose": r("./nodefony/tests/stubs/mongoose.ts"),
    },
  },
});
