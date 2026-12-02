import { defineConfig } from "vitest/config";
import { transformCache } from "../../../../scripts/test/vitest/perf.ts";
import { tmpGuard } from "../../../../scripts/test/vitest/tmp-guard.ts";
import {
  gateReporter,
  MAILPIT_GATE,
  type GateExpectations,
} from "../../../../scripts/test/vitest/gates.ts";

/**
 * Décors que cette passe exige — lus aussi par l'onglet Décors de la console.
 * `proof` porte sur le nom d'un cas PASSÉ : le décor a SERVI, pas seulement
 * été posé. Sans Mailpit, le banc saute et la passe le NOMME (rouge sous `CI`
 * sauf absence énoncée par `NF_GATES_ALLOW`).
 */
export const expectations: GateExpectations = () => [
  { gate: MAILPIT_GATE, proof: "Mailpit réel" },
];

/**
 * Config Vitest du module — suite UNITAIRE ; seul le banc Mailpit frappe le
 * réseau, et seulement si son décor est posé.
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
export default defineConfig({
  test: {
    // Socle du dépôt du framework : dossier temporaire propre à la passe, contrôlé
    // et supprimé au teardown (un test qui ne nettoie pas fait échouer la passe),
    // et cache de transformation hors de la forge.
    globalSetup: tmpGuard(),
    ...transformCache,
    reporters: ["default", gateReporter(expectations)],
    include: ["tests/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "tests/**/*.e2e.test.ts"],
  },
  oxc: {
    decorator: { legacy: true, emitDecoratorMetadata: false },
  },
});
