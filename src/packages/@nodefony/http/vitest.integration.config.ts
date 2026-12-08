import { defineConfig, configDefaults } from "vitest/config";
import { fileURLToPath } from "node:url";
import {
  FFMPEG_EXPECTATION,
  gateReporter,
  KEYCLOAK_GATE,
  type GateExpectations,
} from "../../../../scripts/test/vitest/gates.ts";
import type { GateExpectation } from "../../../../scripts/test/vitest/gates.ts";
import { transformCache } from "../../../../scripts/test/vitest/perf.ts";
import { tmpGuard } from "../../../../scripts/test/vitest/tmp-guard.ts";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * Les cas qui ne peuvent s'écrire que contre un serveur de DÉVELOPPEMENT — ils
 * regardent une capacité d'observabilité que la production éteint pour ne rien
 * allouer (profil par frame, phases du pipeline, trace WS, 499 interne, stack
 * dans le corps d'erreur). Chacun porte un `skipIf(IS_PROD_TARGET)`.
 */
const DEV_ONLY_PROOFS: readonly string[] = [
  "error.stack is present in development",
  "radiographie PAR FRAME",
  "WS trace logging",
  "internal 499",
  "Context.phases",
  "phases post-action",
];

/**
 * Leurs CONTREPARTIES de production — ce que le mode livré doit tenir là où le
 * développement montre ses entrailles : rien ne fuit du corps d'erreur, et le
 * pont RPC répond quand même.
 */
const PROD_ONLY_PROOFS: readonly string[] = [
  "aucune entraille ne franchit la frontière",
  "le pont répond SANS radiographie",
];

/**
 * Les preuves de JETONS, exigées dans les DEUX modes : publication de l'émetteur
 * (RFC 8414), vérification d'un jeton par découverte, liaison d'audience
 * (RFC 8707). Leurs suites se sautent quand l'application ne publie rien — ce qui
 * est le cas d'une production sans `NF_JWT_ISSUER`. La marche `production` de la
 * forge les a ainsi évitées sans que rien ne tombe ; les exiger ici fait d'un
 * `NF_JWT_ISSUER` oublié un rouge, plus un silence.
 */
const TOKEN_PROOFS: readonly string[] = [
  "le document est SERVI, sans authentification",
  "le jeton est vérifié et le sujet rattaché au compte LOCAL",
  "demandé pour l'autre ressource, il ouvre CETTE porte",
];

/**
 * Les preuves du banc Keycloak (`oauth2-keycloak.test.ts`) : le flux de connexion
 * complet, la même personne retrouvant le même compte par l'API, et un refus
 * PKCE rendu par le serveur — pas par un double.
 */
const KEYCLOAK_PROOFS: readonly string[] = [
  "flux BFF Keycloak",
  "désigne le MÊME compte que sa session",
  "invalid_grant rendu PAR Keycloak",
];

/**
 * L'attente de la passe, décidée au MOMENT DU RAPPORT — le mode du serveur visé
 * n'est connu qu'après la sonde du `globalSetup`, donc bien après la lecture de
 * ce fichier.
 *
 * Pourquoi l'exiger : un `skipIf` est un silence, et un silence se retourne. Si
 * la sonde échoue, si un banc est renommé, si un `skipIf` part à l'envers, les
 * cas concernés cessent de tourner DANS LES DEUX MODES sans que rien ne tombe —
 * c'est très exactement la classe de défaut que le reste de cette configuration
 * existe pour rendre impossible. Chaque mode doit donc PROUVER les cas qui lui
 * sont propres.
 */
function modeExpectations(): GateExpectation[] {
  const prod = (process.env.NF_TEST_ENV ?? "development") === "production";
  return [
    {
      label: prod
        ? "cas propres à la PRODUCTION"
        : "cas propres au DÉVELOPPEMENT",
      proof: prod ? PROD_ONLY_PROOFS : DEV_ONLY_PROOFS,
    },
    { label: "preuves de jetons (émetteur, audience)", proof: TOKEN_PROOFS },
    // Keycloak RÉEL : le décor (variables) ET la preuve qu'il a servi — une
    // variable posée vers un realm muet laisserait le banc se sauter en vert.
    { gate: KEYCLOAK_GATE, proof: KEYCLOAK_PROOFS },
    // Un VRAI lecteur HLS (ffmpeg) sur des plages servies depuis la mémoire :
    // capacité de la machine, constatée par le banc — son absence s'énonce.
    FFMPEG_EXPECTATION,
  ];
}

/**
 * Suite d'INTÉGRATION @nodefony/http (ex-`.mocharc.integration.json`).
 *
 * Tests serveur LIVE (127.0.0.1:5151/5152) : HTTP/HTTPS/HTTP2, routing, WS, décorateurs.
 * Prérequis : serveur dev UP (skill nodefony-start-server). Exclut la suite lourde
 * (`load/**
 * Décors que cette passe exige — lus aussi par l'onglet Décors de la console
 * (`scripts/test/lib/testbed.ts`), pour dire quelle suite chaque décor débloque.
 */
export const expectations: GateExpectations = modeExpectations;

/**` + `memory.test.ts`) → c'est la non-régression rapide.
 *
 * Séquentiel forcé (`fileParallelism:false`, un fichier à la fois) : tous les fichiers tapent
 * LE MÊME serveur — la parallélisation introduirait du bruit (sessions, ports, ordering).
 * Mocha tournait déjà en un seul process séquentiel : on préserve ce comportement.
 */
export default defineConfig({
  test: {
    ...transformCache,
    globals: true,
    // Aucune cible d'INFRA n'est déclarée ici : cette suite parle à un serveur
    // local, pas à une base. Ce que le rapporteur exige, c'est que les cas
    // propres au MODE du serveur visé aient réellement tourné (cf
    // `modeExpectations`) — la contrepartie des `skipIf`/`runIf` semés dans la
    // suite. Il sert aussi l'autre usage, `NF_GATES_EXPECT`, par lequel une
    // PASSE (et non le paquet) exige qu'un cas précis ait tourné : c'est le
    // besoin d'une étape qui sélectionne par `-t`, où un motif qui ne mord plus
    // laisse vitest sortir 0 avec zéro cas exécuté.
    reporters: ["default", gateReporter(expectations)],
    include: [
      "nodefony/tests/http/**/*.test.ts",
      "nodefony/tests/integration/**/*.test.ts",
      "nodefony/tests/routing/**/*.test.ts",
      "nodefony/tests/websockets/**/*.test.ts",
    ],
    exclude: [
      ...configDefaults.exclude,
      "nodefony/tests/http/memory.test.ts",
      // Décor à part (nginx + haproxy) : `vitest.proxy.config.ts`, job « Décor (proxy) ».
      "nodefony/tests/integration/reverse-proxy.test.ts",
      // Bancs qui saturent une ressource du serveur ENTIER (budget par IP…) :
      // joués SEULS après la passe parallèle, `vitest.exclusive.config.ts`.
      "nodefony/tests/**/*.exclusive.test.ts",
    ],
    setupFiles: [r("./nodefony/tests/vitest.setup.ts")],
    // Sonde le mode du serveur (route publique /livez) → NF_TEST_ENV, lu
    // par describe.skipIf(IS_PROD_TARGET) pour skipper les tests dev-only en prod.
    // + garde des fichiers reçus en upload : une suite qui poste sans purger fait
    // échouer la passe (uploadResidue.global.ts).
    globalSetup: tmpGuard(
      r("./nodefony/tests/probeServerEnv.global.ts"),
      r("./nodefony/tests/uploadResidue.global.ts"),
    ),
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  resolve: {
    alias: {
      "@nodefony/mongoose": r("./nodefony/tests/stubs/mongoose.ts"),
    },
  },
});
