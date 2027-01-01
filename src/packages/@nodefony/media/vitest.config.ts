import { defineConfig } from "vitest/config";
import { transformCache } from "../../../../scripts/test/vitest/perf.ts";
import { tmpGuard } from "../../../../scripts/test/vitest/tmp-guard.ts";

/**
 * Config Vitest du module — suite UNITAIRE, qui ne frappe jamais le réseau.
 *
 * ⚠️ Le bloc `oxc` est OBLIGATOIRE : Vitest transforme les tests via oxc/rolldown,
 * qui ne lit PAS le `experimentalDecorators` du tsconfig. Sans lui, les décorateurs
 * (@controller, @route, @services, DI) sortiraient bruts et Node lèverait
 * `SyntaxError` au chargement. Aucun type émis
 * n'est lu (`emitDecoratorMetadata: false`) : une dépendance se nomme par `@Inject`.
 *
 * ⚠️ Les `*.e2e.test.ts` sont EXCLUS, exactement comme dans l'application.
 * `nodefony create entity --module <ce module>` en pose un par ressource, et un
 * test de bout en bout suppose un serveur DÉMARRÉ : c'est la suite e2e de
 * l'application qui le lance, une fois pour toutes, puisqu'un module ne démarre
 * pas seul. Sans cette exclusion, `npm test` du module frappe un serveur absent
 * et échoue — chaque gabarit étant pourtant juste isolément.
 */
const NEVER = ["**/node_modules/**", "**/dist/**", "tests/**/*.e2e.test.ts"];
const BENCHES = [
  "tests/**/*Chrome.test.ts",
  "tests/**/*Gpu.test.ts",
  "tests/clientMediaBinauralBench.test.ts",
];

/**
 * En CI, les bancs Chrome ne se jouent que sur demande (`NF_CHROME_REQUIRED=1`) :
 * seize minutes, et des mesures en temps réel que les autres suites de la passe
 * fausseraient. Demander `--project bench` sans la variable y échoue, en le disant.
 */
const WITH_BENCHES =
  process.env["CI"] === undefined || process.env["NF_CHROME_REQUIRED"] === "1";
if (!WITH_BENCHES)
  console.warn(
    "média : bancs Chrome NON joués (CI sans NF_CHROME_REQUIRED=1) — tests/README.md",
  );

export default defineConfig({
  test: {
    // Socle du dépôt du framework : dossier temporaire propre à la passe, contrôlé
    // et supprimé au teardown (un test qui ne nettoie pas fait échouer la passe),
    // et cache de transformation hors de la forge.
    globalSetup: tmpGuard(),
    ...transformCache,
    // Une limite d'attente n'est là que pour un BLOCAGE. Aucun test de la suite
    // ne mesure le temps réel, mais beaucoup rendent la main des centaines de
    // fois par `setTimeout(0)` : ~15 ms chacun sous Windows, contre ~1 ms ailleurs.
    testTimeout: 60_000,
    // `unit` et `dom` d'abord ; `bench` pilote un vrai Chrome, UN fichier à la
    // fois : lancés ensemble, les bancs temps réel se gênent et ne jugent rien.
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/**/*.test.ts"],
          exclude: [...NEVER, ...BENCHES, "tests/**/*.dom.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "jsdom",
          include: ["tests/**/*.dom.test.ts"],
          exclude: NEVER,
        },
      },
      ...(WITH_BENCHES
        ? [
            {
              extends: true as const,
              test: {
                name: "bench",
                include: BENCHES,
                exclude: NEVER,
                fileParallelism: false,
              },
            },
          ]
        : []),
    ],
  },
  oxc: {
    decorator: { legacy: true, emitDecoratorMetadata: false },
  },
});
