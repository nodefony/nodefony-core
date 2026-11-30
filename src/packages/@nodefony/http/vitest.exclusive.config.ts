import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import {
  gateReporter,
  type GateExpectations,
} from "../../../../scripts/test/vitest/gates.ts";
import { transformCache } from "../../../../scripts/test/vitest/perf.ts";
import { tmpGuard } from "../../../../scripts/test/vitest/tmp-guard.ts";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * Bancs EXCLUSIFS d'@nodefony/http (`*.exclusive.test.ts`) — joués SEULS
 * contre le serveur live, APRÈS la passe d'intégration parallèle
 * (`npm run test:integration` à la racine les enchaîne).
 *
 * Un banc est exclusif quand il pose ou sature une ressource du serveur
 * ENTIER, partagée par tout ce qui lui parle depuis la même adresse : le budget
 * de connexions longues par IP (`wsMaxConnectionsPerIp`), réglé à chaud. Turbo
 * lance les intégrations de http, framework, devkit, ai et frontend en
 * parallèle contre le même serveur ; joué au milieu, un tel banc vole les
 * places des autres suites et elles volent la sienne (#1001).
 *
 * En DÉVELOPPEMENT, la passe doit PROUVER qu'elle a joué ses cas : un
 * `skipIf` à l'envers ou une sonde de mode ratée les sauterait en vert.
 */
export const expectations: GateExpectations = () =>
  (process.env.NF_TEST_ENV ?? "development") === "production"
    ? []
    : [{ label: "plafond de connexions par IP", proof: ["V30 ·", "V31 ·"] }];

export default defineConfig({
  test: {
    ...transformCache,
    globals: true,
    reporters: ["default", gateReporter(expectations)],
    include: ["nodefony/tests/**/*.exclusive.test.ts"],
    setupFiles: [r("./nodefony/tests/vitest.setup.ts")],
    // Sonde le mode du serveur (route publique /livez) → NF_TEST_ENV.
    globalSetup: tmpGuard(r("./nodefony/tests/probeServerEnv.global.ts")),
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
