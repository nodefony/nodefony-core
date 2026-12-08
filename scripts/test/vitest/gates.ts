/**
 * **Gates d'infrastructure des suites de test — source unique du monorepo.**
 *
 * Deux rôles, volontairement dans le MÊME fichier (l'un ment sans l'autre) :
 *
 * 1. **Le catalogue** des variables d'environnement qui conditionnent l'accès à
 *    un serveur réel (PostgreSQL, MySQL/MariaDB, Redis). Une variable écrite à
 *    deux endroits finit par diverger — vécu : la suite Redis se gate sur
 *    `NF_REDIS_TEST_URL` alors que le reste du package lit `NF_REDIS_URL`, et lancer la
 *    suite avec la seconde skippait 14 tests **en silence, tout en restant vert**.
 * 2. **Le rapporteur** qui, en fin de suite, dit à voix haute ce qui n'a PAS été
 *    exécuté, comment l'exécuter — et qui **fait ÉCHOUER la passe en intégration
 *    continue** quand une cible déclarée n'a pas été exercée.
 *
 * ## Pourquoi c'est nécessaire
 *
 * Vitest compte un test skippé comme un test qui ne bloque pas : la suite finit
 * verte. Sur `@nodefony/drizzle`, un `npm test` sans variables laisse **442 tests
 * sur 781 non exécutés** — soit les deux dialectes de PRODUCTION (PostgreSQL et
 * MySQL) — et annonce quand même un succès. Le vert par défaut ne prouve alors
 * que sqlite, sans jamais le dire.
 *
 * ## Deux régimes, une seule règle
 *
 * La règle est « un test non exécuté n'est pas un test réussi ». Sa sanction
 * dépend de qui lit :
 *
 * - **En local** (`CI` absent) : un AVERTISSEMENT. Travailler sur sqlite sans
 *   lever trois conteneurs est légitime ; bloquer y serait une punition.
 * - **En intégration continue** (`CI` posé) : un ÉCHEC. Personne ne lit un
 *   avertissement jaune dans un job vert — c'est très exactement le silence que
 *   ce fichier existe pour rompre.
 *
 * Un décor sciemment absent s'ÉNONCE, il ne s'oublie pas : `NF_GATES_ALLOW`
 * (ci-dessous) le déclare et le rapport le nomme.
 *
 * ## Deux preuves, pas une
 *
 * Les variables présentes ne prouvent que le DÉCOR. Une URL mal formée, un
 * serveur injoignable : les variables sont là, les suites SAUTENT, et le vert
 * revient. D'où `proof` — au moins un cas PASSÉ dont le nom contient le motif.
 * C'est la seule affirmation qu'un décor absent ne peut pas satisfaire.
 *
 * ## Usage (dans un `vitest.config.ts` de workspace)
 *
 * ```ts
 * import { gateReporter, PG_GATE, MYSQL_GATE } from "../../../../scripts/test/vitest/gates";
 *
 * export default defineConfig({
 *   test: {
 *     reporters: [
 *       "default",
 *       gateReporter([
 *         { gate: PG_GATE, proof: "(postgres)" },
 *         { gate: MYSQL_GATE, proof: "(mysql)" },
 *       ]),
 *     ],
 *   },
 * });
 * ```
 *
 * ## ⚠️ Ce rapporteur se DÉSARME en silence
 *
 * `--reporter=…` en ligne de commande **REMPLACE** `test.reporters` au lieu de
 * s'y ajouter. Une étape qui demande un rapport JSON par la ligne de commande
 * retire donc cette garde — sans un mot, et en restant verte. C'est arrivé au
 * workflow du gate mémoire le jour même où la garde y a été posée : la variable
 * était bien passée, le rapporteur n'était pas chargé.
 *
 * Un rapport supplémentaire se déclare donc DANS la configuration, où il
 * cohabite :
 *
 * ```ts
 * reporters: process.env.CI
 *   ? ["default", ["json", { outputFile: "rapport.json" }], gateReporter(gates)]
 *   : ["default", gateReporter(gates)],
 * ```
 *
 * ## Variables d'environnement lues par le rapporteur
 *
 * | Variable          | Effet                                                        |
 * | ----------------- | ------------------------------------------------------------ |
 * | `CI`              | non vide → une attente non tenue fait ÉCHOUER la passe        |
 * | `NF_GATES_ALLOW`  | liste (virgules) de variables/interrupteurs sciemment absents |
 * | `NF_GATES_EXPECT` | attentes ponctuelles `motif=N` posées par un workflow         |
 *
 *  reporters: gateReporter(PG_GATE)  // dans une config vitest qui touche un serveur réel
 *
 * @usage reporters: ["default", gateReporter([PG_GATE])]  // config vitest d’une suite qui touche un serveur réel
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Racine du dépôt : ce fichier vit dans `scripts/test/vitest/`. */
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * Une cible d'infra dont l'exécution dépend de variables d'environnement.
 *
 * **Une seule source par cible** : `values()` produit les variables ET leurs
 * valeurs (lues dans le compose). Le nom des variables (`env`) et le mode d'emploi
 * (`how`) en DÉRIVENT — les écrire séparément recréerait la liste dupliquée que ce
 * fichier existe précisément pour supprimer, et un mode d'emploi faux est pire
 * qu'absent.
 */
export interface EnvGate {
  /** Nom lisible de la cible (ex. `"PostgreSQL"`). */
  label: string;
  /**
   * Service docker qui fournit cette cible, et son profil compose éventuel.
   * Absent = cible sans conteneur dédié.
   */
  service?: {
    name: string;
    profile?: string;
    /**
     * Services du compose démarrés AVEC le principal, quand le décor en exige
     * plusieurs sans dépendance déclarée entre eux (`depends_on`) : sans eux,
     * `up -d <name>` laisse une partie du décor éteinte, et les cas qui la
     * visent sautent ou échouent sur un refus de connexion.
     */
    companions?: readonly string[];
  };
  /**
   * Variables que le SERVEUR doit porter lui aussi, pas seulement le process de
   * test — le décor a deux versants. `test:all` pose les variables du test ;
   * celles-ci vivent dans le `.env` du poste, et leur absence ne se voit qu'à un
   * 404 ou un refus de connexion sans explication.
   */
  serverEnv?: readonly string[];
  /**
   * Variables à poser pour exercer la cible, avec leurs valeurs de dev.
   *
   * **Fonction, pas objet** : les identifiants sont LUS dans le compose au moment
   * de l'appel. Rien n'est donc lu tant qu'on n'en a pas besoin.
   */
  values: () => Record<string, string>;
  /**
   * URL à interroger sur l'HÔTE pour savoir que le serveur est prêt.
   *
   * À poser quand l'image ne PEUT pas porter de sonde docker — une image
   * distroless n'a ni `/bin/sh` ni `curl`, donc `docker inspect` rend
   * éternellement « none », que le serveur réponde ou non. Sans cette URL, un
   * conteneur à peine démarré est déclaré prêt et les premiers cas échouent sur
   * un refus qui parle du réseau au lieu du code.
   */
  readyUrl?: string;
  /** Note libre affichée sous le mode d'emploi (variante, piège connu). */
  note?: string;
  /**
   * Mise en état du serveur, jouée en ADMINISTRATEUR dans le conteneur une fois
   * la sonde de santé verte — ce que l'image ne pose pas d'elle-même.
   *
   * Rejouée à CHAQUE préparation, donc idempotente : c'est ce qui la fait
   * porter aussi sur un volume créé avant elle, qu'un script d'initialisation
   * de l'image ne revisite jamais. La forge l'applique par
   * `scripts/test/provision-gate.ts` — la même source, jamais une recopie.
   */
  provision?: () => IGateProvision;
}

/** Commande d'administration à jouer dans le conteneur d'une cible. */
export interface IGateProvision {
  /** Ce que la commande accorde, en clair (affiché par `test:all` et la forge). */
  what: string;
  /** Variables passées à `docker exec -e` — le secret n'entre jamais dans l'argv. */
  env: Record<string, string>;
  /** Commande jouée dans le conteneur. */
  argv: readonly string[];
}

/**
 * Préfixe des bases que les bancs MySQL créent et détruisent pour eux seuls.
 *
 * MySQL n'a pas de schéma distinct de la base : là où un banc PostgreSQL
 * s'isole dans un schéma jetable, un banc MySQL a besoin d'une BASE jetable.
 * L'utilisateur applicatif n'a de droits que sur la base de travail ; le décor
 * lui accorde en plus les bases `nf_…`, et aucune autre.
 */
export const BENCH_DATABASE_PREFIX = "nf_";

/**
 * Accorde à l'utilisateur applicatif les bases jetables des bancs.
 *
 * Vécu (#790) : faute de ce droit, les bancs d'adoption partageaient la base
 * de travail ; une table laissée par un voisin entrait dans la référence lue
 * sur la base, et le diff suivant proposait de la SUPPRIMER — un rouge
 * intermittent qui accusait le produit.
 *
 * @param client - client SQL de l'image (`mysql`, ou `mariadb` qui n'a plus l'autre)
 * @param user - utilisateur applicatif à qui accorder le droit
 * @param rootPassword - mot de passe administrateur du conteneur
 */
function benchDatabasesGrant(
  client: string,
  user: string,
  rootPassword: string,
): IGateProvision {
  const pattern = `${BENCH_DATABASE_PREFIX.replaceAll("_", "\\_")}%`;
  return {
    what: `bases ${BENCH_DATABASE_PREFIX}… accordées à ${user}`,
    env: { MYSQL_PWD: rootPassword },
    argv: [
      client,
      "-uroot",
      "-e",
      `GRANT ALL PRIVILEGES ON \`${pattern}\`.* TO '${user}'@'%'`,
    ],
  };
}

/**
 * Appel de `docker` qui joue la mise en état d'une cible dans un conteneur, ou
 * `null` si la cible n'en déclare pas.
 *
 * Les variables passent par l'ENVIRONNEMENT du client docker (`-e NOM` sans
 * valeur) : un `-e NOM=secret` se lirait dans la liste des processus de l'hôte.
 *
 * @param gate - la cible
 * @param container - nom ou identifiant du conteneur (`nodefony-<service>` en
 *   local, l'identifiant du service sous la forge)
 * @returns les arguments de `docker` et les variables à lui transmettre
 */
export function provisionArgs(
  gate: EnvGate,
  container: string,
): { args: string[]; env: Record<string, string> } | null {
  if (!gate.provision) return null;
  const { env, argv } = gate.provision();
  const names = Object.keys(env).flatMap((k) => ["-e", k]);
  return { args: ["exec", ...names, container, ...argv], env };
}

/**
 * Interrupteurs qui n'ouvrent pas une INFRA mais un COÛT : bancs de performance,
 * boots CLI réels, ruptures de charge. Ils sont fermés par défaut à raison — mais
 * leur silence ressemble à s'y méprendre à une suite complète.
 *
 * Le rapport les nomme pour que « 47 sautés » cesse d'être un chiffre opaque.
 */
export const OPT_IN_SWITCHES: ReadonlyArray<{ env: string; what: string }> = [
  {
    env: "NF_RUN_PERF",
    what: "micro-bancs de performance (seuils non déterministes)",
  },
  {
    env: "NF_RUN_CLI_BOOT",
    what: "boots CLI réels (lents : un kernel par cas)",
  },
  {
    env: "NF_RUN_CONPTY",
    what:
      "questions au pied d'une console node-pty — ConPTY sous Windows " +
      "(exige `npm i --no-save node-pty`)",
  },
  { env: "NF_RUN_CLUSTER_E2E", what: "scénarios cluster multi-process" },
  {
    env: "NF_RUN_WS_RUPTURE",
    what: "sondes de rupture WebSocket (épuisent les ports)",
  },
  {
    env: "NF_RUN_LONG_STREAM",
    what:
      "flux d'octets tenus à leurs délais RÉELS — défaut d'idleTimeout (30 s) " +
      "et idleTimeout: 0 pendant 40 s, ~80 s en tout",
  },
  {
    env: "NF_RUN_DB_OUTAGE",
    what:
      "coupures RÉELLES de base (arrête et relance un conteneur ; exige aussi " +
      "NF_DB_OUTAGE_{PG,MYSQL,MONGO}_CONTAINER)",
  },
  {
    env: "NF_REAL_SCHEMA_SPECS",
    what:
      "banc de schéma réel : chemin du specs.json d'un corpus tiers converti " +
      "(jamais versionné) — posé par bench-real-schema.mjs",
  },
  {
    env: "NF_REAL_SCHEMA_EVOLUTION",
    what:
      "banc d'évolution d'un schéma réel : fichier { from, to, renames, drops } " +
      "d'une version à la suivante — posé par bench-real-schema.mjs --evolve",
  },
];

/**
 * Masque le secret d'une URL de connexion pour l'affichage.
 *
 * Un rapport lisible ne doit pas devenir une fuite : ces URL finissent dans des
 * copies d'écran, des tickets et des journaux de CI.
 */
export function redactUrl(url: string): string {
  return url.replace(/(:\/\/[^:/@]*:)[^@]*@/, "$1***@");
}

/** Noms de variables dont la valeur entière est un secret. */
const SECRET_NAME = /(SECRET|PASSWORD|TOKEN|_KEY)$/;

/**
 * Masque une valeur d'environnement pour l'affichage, d'après son NOM.
 *
 * {@link redactUrl} ne voit que le mot de passe d'une URL : un secret posé seul
 * (`NF_KEYCLOAK_CLIENT_SECRET`) passait en clair dans le rapport de `test:all`.
 * Seule règle de masquage du dépôt pour ces variables — rapport de passe et
 * onglet Décors de la console l'appellent tous deux.
 *
 * @param name - nom de la variable
 * @param value - sa valeur
 * @returns `***` pour un secret nommé comme tel, sinon l'URL masquée
 */
export function redactValue(name: string, value: string): string {
  return SECRET_NAME.test(name) ? "***" : redactUrl(value);
}

/** Les variables requises par une gate — dérivées de {@link EnvGate.values}. */
export function gateEnv(gate: EnvGate): string[] {
  return Object.keys(gate.values());
}

/**
 * La valeur POSÉE pour une variable de cette gate — `undefined` si absente ou vide.
 *
 * **À préférer à `process.env.X` dans un banc.** Un banc qui nomme sa variable
 * lui-même finit par nommer une AUTRE variable que celle dont son propre
 * rapporteur constate l'absence : le décor est là, les cas tournent, et la passe
 * échoue en annonçant « cible non exercée » — ou pire, ils sautent en silence
 * pendant que la gate voit sa variable posée. Passer par ici rend les deux
 * impossibles : le nom demandé doit être un nom que la gate exige.
 *
 * @param gate - la cible dont on veut lire le décor.
 * @param name - la variable, telle que la gate la nomme.
 * @returns la valeur posée, ou `undefined`.
 * @throws Error si `name` n'est pas une variable de cette gate — c'est un banc
 *   qui a inventé un nom, exactement la faute que ce helper existe pour rendre
 *   visible.
 */
export function gateValue(gate: EnvGate, name: string): string | undefined {
  const attendues = gateEnv(gate);
  if (!attendues.includes(name)) {
    throw new Error(
      `${name} n'est pas une variable de « ${gate.label} » ` +
        `(attendues : ${attendues.join(", ")}). Un banc ne choisit pas le nom ` +
        `de son décor : il le tient de la gate qui le contrôle.`,
    );
  }
  const value = (process.env[name] ?? "").trim();
  return value === "" ? undefined : value;
}

/** Commande docker qui démarre la cible, ou `null` si elle n'a pas de service. */
export function gateUpCommand(gate: EnvGate): string | null {
  if (!gate.service) return null;
  const profile = gate.service.profile
    ? ` --profile ${gate.service.profile}`
    : "";
  const names = [gate.service.name, ...(gate.service.companions ?? [])];
  return `${COMPOSE}${profile} up -d ${names.join(" ")}`;
}

/** Mode d'emploi copiable — dérivé du service et des valeurs, jamais retapé. */
export function gateHow(gate: EnvGate): string[] {
  const lines: string[] = [];
  const up = gateUpCommand(gate);
  if (up) lines.push(up);
  const assignments = Object.entries(gate.values()).map(
    ([k, v]) => `${k}=${v}`,
  );
  lines.push(`${assignments.join(" ")} npm test`);
  if (gate.note) lines.push(`# ${gate.note}`);
  return lines;
}

const COMPOSE_FILE = "docker/docker-compose.yml";
const COMPOSE = `docker compose -f ${COMPOSE_FILE}`;

/**
 * Identifiants par défaut **lus dans `docker/docker-compose.yml`**, jamais
 * recopiés ici.
 *
 * Le compose est entièrement paramétré (`${POSTGRES_PORT:-5432}`, …) : ces
 * `:-défaut` SONT la vérité de l'infra de dev. Les retaper dans ce fichier en
 * ferait une seconde source — la liste dupliquée, version identifiants — qui
 * mentirait dès que quelqu'un change un port ou un mot de passe. Un message
 * d'aide faux est pire que pas de message.
 *
 * `docker/.env` est lu en priorité quand il existe, parce que c'est ce que
 * docker compose lui-même fait : la commande affichée reste celle qui marche.
 */
let composeCache: Map<string, string> | null = null;

function composeDefaults(): Map<string, string> {
  if (composeCache) return composeCache;
  const values = new Map<string, string>();
  try {
    // Les modules natifs sont importés statiquement (ESM strict, règle projet) ;
    // c'est la LECTURE qui est paresseuse — rien n'est lu tant qu'aucun rapport
    // n'est affiché, et ce fichier est chargé par toutes les configs vitest.
    const root = REPO_ROOT;

    const yaml = readFileSync(join(root, COMPOSE_FILE), "utf8");
    for (const [, key = "", fallback = ""] of yaml.matchAll(
      /\$\{([A-Z_]+):-([^}]*)\}/g,
    )) {
      values.set(key, fallback);
    }
    // `docker/.env` gagne sur les `:-défaut`, exactement comme pour compose.
    const envFile = join(root, "docker", ".env");
    if (existsSync(envFile)) {
      for (const line of readFileSync(envFile, "utf8").split("\n")) {
        const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (m) {
          const [, key = "", raw = ""] = m;
          values.set(key, raw.replace(/^["']|["']$/g, ""));
        }
      }
    }
  } catch {
    // Compose absent (paquet publié, checkout partiel) → on retombe sur les
    // valeurs passées en `fallback`. Informer ne doit jamais faire échouer.
  }
  composeCache = values;
  return values;
}

/** Valeur du compose pour `name`, ou `fallback` si l'infra n'est pas lisible. */
function fromCompose(name: string, fallback: string): string {
  return composeDefaults().get(name) ?? fallback;
}

export const PG_GATE: EnvGate = {
  label: "PostgreSQL",
  service: { name: "postgres", profile: "postgres" },
  values: () => ({
    NF_PG_URL:
      `postgres://${fromCompose("POSTGRES_USER", "nodefony")}` +
      `:${fromCompose("POSTGRES_PASSWORD", "nodefony-dev")}` +
      `@127.0.0.1:${fromCompose("POSTGRES_PORT", "5432")}` +
      `/${fromCompose("POSTGRES_DB", "nodefony")}`,
  }),
};

/**
 * Le dialecte `mysql` couvre MySQL Community ET MariaDB : le compose expose les
 * deux (MariaDB en quotidien, MySQL sur un autre port pour prouver la compat),
 * d'où les deux commandes — avec les ports réels de CE compose.
 */
export const MYSQL_GATE: EnvGate = {
  label: "MySQL / MariaDB",
  service: { name: "mariadb", profile: "mariadb" },
  values: () => ({
    NF_MYSQL_URL:
      `mysql://${fromCompose("MARIADB_USER", "nodefony")}` +
      `:${fromCompose("MARIADB_PASSWORD", "nodefony-dev")}` +
      `@127.0.0.1:${fromCompose("MARIADB_PORT", "3306")}` +
      `/${fromCompose("MARIADB_DATABASE", "nodefony")}`,
  }),
  provision: () =>
    benchDatabasesGrant(
      "mariadb",
      fromCompose("MARIADB_USER", "nodefony"),
      fromCompose("MARIADB_ROOT_PASSWORD", "nodefony-dev"),
    ),
  note: `MySQL Community est un AUTRE serveur (profil "mysql", port ${fromCompose("MYSQL_PORT", "3307")}) — cf MYSQL_COMMUNITY_GATE`,
};

/**
 * MySQL **Community** — la même variable que MariaDB, un serveur différent.
 *
 * MariaDB est un fork : même protocole, même driver, même dialecte drizzle. Mais
 * « même dialecte » n'est pas « même serveur » — la collation par défaut, les
 * bornes numériques et le comportement de `ON DUPLICATE KEY UPDATE` ont déjà
 * divergé entre les deux. Exercer l'un ne dit rien de l'autre.
 *
 * Les deux partagent `NF_MYSQL_URL` : on ne peut pas les couvrir dans la même
 * passe, il faut rejouer les suites ORM en pointant l'autre serveur. C'est ce que
 * fait `npm run test:all -- --dialects`.
 */
export const MYSQL_COMMUNITY_GATE: EnvGate = {
  label: "MySQL Community",
  service: { name: "mysql", profile: "mysql" },
  values: () => ({
    NF_MYSQL_URL:
      `mysql://${fromCompose("MYSQL_USER", "nodefony")}` +
      `:${fromCompose("MYSQL_PASSWORD", "nodefony-dev")}` +
      `@127.0.0.1:${fromCompose("MYSQL_PORT", "3307")}` +
      `/${fromCompose("MYSQL_DATABASE", "nodefony")}` +
      // MySQL 8 + mysql2 ≥ 3.26 : sans TLS, le premier contact après un redémarrage (cache caching_sha2 vide) exige la clé publique du serveur — permise ici parce que le décor est en boucle locale. Le produit ne l'impose jamais : son diagnostic nomme les deux remèdes (orm-core connectionDiagnosis.ts#diagnoseConnectionFailure).
      "?allowPublicKeyRetrieval=true",
  }),
  provision: () =>
    benchDatabasesGrant(
      "mysql",
      fromCompose("MYSQL_USER", "nodefony"),
      fromCompose("MYSQL_ROOT_PASSWORD", "nodefony-dev"),
    ),
  note: "partage NF_MYSQL_URL avec MariaDB — se joue dans une passe séparée",
};

/**
 * Redis exige **deux** variables : `NF_REDIS_URL` (bancs de pagination) et
 * `NF_REDIS_TEST_URL` (banc comportemental, sur un index dédié pour ne pas polluer
 * la base de travail). Les deux portent le mot de passe — le serveur du compose
 * tourne en `requirepass`, et sans lui la connexion échoue en `NOAUTH`.
 */
export const REDIS_GATE: EnvGate = {
  label: "Redis (serveur réel)",
  service: { name: "redis" },
  values: () => {
    const pass = fromCompose("REDIS_PASSWORD", "nodefony-dev");
    const port = fromCompose("REDIS_PORT", "6379");
    return {
      // Index 14 : le serveur que lève `test:all` y écrit ses sessions (~9 000
      // par passe), jamais dans la base 0 du développeur — `test:all` les
      // y purge (`scripts/lib/redis-session-purge.mjs`, #399).
      NF_REDIS_URL: `redis://:${pass}@127.0.0.1:${port}/14`,
      // Index dédié : le banc comportemental purge sa base, il ne doit pas
      // emporter celle des bancs de pagination.
      NF_REDIS_TEST_URL: `redis://:${pass}@127.0.0.1:${port}/15`,
    };
  },
};

/**
 * MongoDB exige un **replica set**, pas seulement un serveur : sans lui, Mongo
 * refuse toute session transactionnelle, et les bancs qui prouvent l'atomicité
 * échoueraient sur une erreur qui ne parle pas du décor.
 *
 * Particularité de cette cible : à défaut de `NF_MONGO_TEST_URI`, la suite tente de
 * télécharger et lancer un `mongod` éphémère. Quand ça échoue (hors ligne, binaire
 * absent), elle **skippe sans rien casser** — 146 tests peuvent rester muets
 * derrière un vert. D'où cette gate : nommer la cible non exercée est le seul
 * moyen de distinguer « couvert » de « silencieusement absent ».
 */
export const MONGO_GATE: EnvGate = {
  label: "MongoDB (replica set)",
  service: { name: "mongo", profile: "mongo" },
  values: () => ({
    NF_MONGO_TEST_URI:
      `mongodb://127.0.0.1:${fromCompose("MONGO_PORT", "27017")}` +
      `/?replicaSet=${fromCompose("MONGO_REPLSET", "rs0")}`,
  }),
};

/**
 * MongoDB comme base de l'APPLICATION — le décor qui fait **démarrer un serveur
 * Nodefony sur Mongo**, et non celui de ses magasins.
 *
 * 🔴 Deux variables, deux usages, et les confondre laisse un trou entier. Sous
 * {@link MONGO_GATE}, `NF_MONGO_TEST_URI` fait tourner les bancs de magasin :
 * ils montent l'ORM à la main, sans noyau. Le signal qui fait démarrer une
 * application sur Mongo est `NF_DATABASE_URL` — c'est lui que le manifeste lit
 * (`when: ctx.infra.database?.family === "mongo"`). Tant que personne ne le
 * posait, huit briques durables n'avaient jamais été exercées derrière un vrai
 * boot, et deux défauts s'y cachaient qu'aucune suite ne pouvait voir : un ORM
 * chargé après `@nodefony/security`, et une entité `User` absente de
 * l'auto-register.
 *
 * La base porte un nom À ELLE : un banc qui écrit dans la base de travail du
 * développeur salirait le décor qu'il est censé mesurer.
 */
export const MONGO_BOOT_GATE: EnvGate = {
  label: "MongoDB — démarrage de l'application",
  service: { name: "mongo", profile: "mongo" },
  values: () => ({
    NF_DATABASE_URL:
      `mongodb://127.0.0.1:${fromCompose("MONGO_PORT", "27017")}` +
      `/nodefony_boot?replicaSet=${fromCompose("MONGO_REPLSET", "rs0")}`,
  }),
};

/**
 * Mailpit (canal courriel de `@nodefony/notification`). Le faux transport prouve
 * ce que le canal ENVOIE ; seul un vrai serveur SMTP prouve que le message est
 * ACCEPTÉ et arrive, sous le `Message-ID` dérivé de l'identifiant stable. Deux
 * variables : le SMTP où l'on écrit, l'API HTTP où l'on relit.
 */
export const MAILPIT_GATE: EnvGate = {
  label: "Mailpit (boîte aux lettres réelle)",
  service: { name: "mailpit", profile: "mail" },
  values: () => ({
    NF_MAILPIT_SMTP_TEST_URL: `smtp://127.0.0.1:${fromCompose("MAILPIT_SMTP_PORT", "1025")}`,
    NF_MAILPIT_TEST_URL: `http://127.0.0.1:${fromCompose("MAILPIT_UI_PORT", "8025")}`,
  }),
};

/**
 * Loki (destination de logs LB.4, driver `loki`). Le driver mocké prouve le
 * format LogQL/push ; SEUL un vrai Loki prouve qu'il l'ACCEPTE (labels, fenêtre
 * de rejet des timestamps, `query_range`). Serveur du compose = HTTP simple sans
 * auth (dev). Une seule variable : l'URL de base (le driver ajoute les chemins).
 */
export const LOKI_GATE: EnvGate = {
  label: "Loki (serveur réel)",
  service: { name: "loki", profile: "loki" },
  values: () => ({
    NF_LOKI_TEST_URL: `http://127.0.0.1:${fromCompose("LOKI_PORT", "3100")}`,
  }),
  // L'image est DISTROLESS : aucune sonde docker n'est possible, et le
  // conteneur est « sain » dès qu'il tourne alors que `/ready` rend encore 503
  // pendant une dizaine de secondes.
  readyUrl: `http://127.0.0.1:${fromCompose("LOKI_PORT", "3100")}/ready`,
};

/**
 * OpenSearch (destination de logs LB.4, driver `opensearch`). Idem Loki : le
 * mock prouve le corps `_bulk`/`_search`, un vrai serveur prouve qu'il l'accepte
 * ET que l'index/refresh se comportent comme attendu. Le compose désactive le
 * plugin de sécurité en dev → HTTP simple sans TLS ni auth sur :9200.
 */
export const OPENSEARCH_GATE: EnvGate = {
  label: "OpenSearch (serveur réel)",
  service: { name: "opensearch", profile: "opensearch" },
  values: () => ({
    NF_OPENSEARCH_TEST_URL: `http://127.0.0.1:${fromCompose("OPENSEARCH_PORT", "9200")}`,
  }),
};

/**
 * Reverse-proxy RÉELS devant le serveur (profil compose `proxy`) — nginx pose
 * les `X-Forwarded-*` de fait, haproxy le `Forwarded` standard (RFC 7239) et
 * re-chiffre vers le backend avec validation complète de la chaîne.
 *
 * Ce que ce décor prouve et qu'aucun test unitaire ne peut prouver : que ce
 * qu'un VRAI proxy pose correspond à ce que le serveur ATTEND. Le parser se
 * teste contre l'idée qu'on se fait du format ; un seul mot de configuration
 * renverse l'entrée (`$proxy_add_x_forwarded_for` PRÉSERVE la chaîne forgée par
 * le client, `$remote_addr` l'écrase) sans qu'aucun test unitaire ne bouge — et
 * l'écart est une usurpation d'adresse, pas une différence de style.
 *
 * Trois portes, trois questions distinctes : nginx en clair, haproxy en clair
 * (le lien interne est chiffré, le client NON), haproxy en TLS de bout en bout.
 *
 * ⚠️ Décor à deux versants — le serveur doit écouter une adresse joignable
 * depuis un conteneur (`NF_BIND_ALL=1`, qui active aussi `trustProxy`), et
 * `nodefony.com` doit résoudre vers l'hôte des DEUX côtés (`extra_hosts` dans le
 * compose, `/etc/hosts` côté client).
 */
export const PROXY_GATE: EnvGate = {
  label: "Reverse-proxy réels (nginx + haproxy)",
  service: { name: "nginx", profile: "proxy", companions: ["haproxy"] },
  serverEnv: ["NF_BIND_ALL"],
  values: () => ({
    NF_PROXY_NGINX_URL: `http://localhost:${fromCompose("NGINX_PORT", "8080")}`,
    NF_PROXY_NGINX_EDGE_CSP_URL: `http://localhost:${fromCompose("NGINX_EDGE_CSP_PORT", "8082")}`,
    NF_PROXY_HAPROXY_URL: `http://localhost:${fromCompose("HAPROXY_PORT", "8081")}`,
    NF_PROXY_HAPROXY_TLS_URL: `https://nodefony.com:${fromCompose("HAPROXY_TLS_PORT", "8443")}`,
  }),
  note:
    "Exige un serveur lancé avec NF_BIND_ALL=1 (bind 0.0.0.0 + trustProxy), " +
    "`bash docker/certs/build-haproxy-pem.sh` (cert SAN=nodefony.com), et " +
    "`nodefony.com` dans /etc/hosts côté client.",
};

/** Realm importé par le profil `keycloak` — source unique de ses identifiants. */
const KEYCLOAK_REALM_FILE = join(
  "docker",
  "keycloak",
  "import",
  "realm-nodefony.json",
);

/**
 * Le secret d'un client du realm importé, lu dans le fichier que Keycloak charge
 * lui-même : le recopier ici le ferait diverger du serveur au premier changement.
 */
function realmClientSecret(clientId: string, fallback: string): string {
  try {
    const root = REPO_ROOT;
    const realm: unknown = JSON.parse(
      readFileSync(join(root, KEYCLOAK_REALM_FILE), "utf8"),
    );
    const clients =
      typeof realm === "object" && realm !== null && "clients" in realm
        ? realm.clients
        : null;
    if (Array.isArray(clients)) {
      for (const c of clients as unknown[]) {
        if (
          typeof c === "object" &&
          c !== null &&
          "clientId" in c &&
          c.clientId === clientId &&
          "secret" in c &&
          typeof c.secret === "string"
        ) {
          return c.secret;
        }
      }
    }
  } catch {
    // Realm absent (paquet publié, checkout partiel) : informer sans échouer.
  }
  return fallback;
}

/**
 * Keycloak RÉEL — le seul décor où le client OAuth du framework rencontre un
 * vrai point de jeton : authentification cliente, métadonnées, claims de l'ID
 * token et refus PKCE y viennent d'un produit que personne n'a simulé.
 *
 * Deux versants, comme le proxy : le processus de TEST lit ces variables (banc
 * `oauth2-keycloak.test.ts`), et le SERVEUR doit porter les mêmes — c'est par
 * elles que l'application déclare son fournisseur `keycloak`
 * (`nodefony/config/security.ts`). Le serveur doit aussi faire confiance à la CA
 * de développement (`NODE_EXTRA_CA_CERTS`, posé par `start.sh`) : Keycloak sert
 * le certificat de l'application.
 */
export const KEYCLOAK_GATE: EnvGate = {
  label: "Keycloak (connexion OpenID Connect réelle)",
  service: { name: "keycloak", profile: "keycloak" },
  serverEnv: [
    "NF_KEYCLOAK_ISSUER",
    "NF_KEYCLOAK_CLIENT_ID",
    "NF_KEYCLOAK_CLIENT_SECRET",
  ],
  values: () => ({
    NF_KEYCLOAK_ISSUER: `https://localhost:${fromCompose("KEYCLOAK_PORT", "8444")}/realms/nodefony`,
    NF_KEYCLOAK_CLIENT_ID: "nodefony-dev",
    NF_KEYCLOAK_CLIENT_SECRET: realmClientSecret(
      "nodefony-dev",
      "nodefony-dev-keycloak-secret",
    ),
  }),
  note:
    "Le SERVEUR doit être démarré avec les mêmes variables (`.env`) — " +
    "sans elles il ne déclare pas le fournisseur `keycloak` et le banc rend 404.",
};

/**
 * Interopérabilité gRPC avec `grpcurl` (grpc-go) — ADR-0026 D13, #695 critère 53.
 *
 * Une CAPACITÉ de la machine, pas une variable : le banc
 * (`framework/nodefony/tests/integration/grpc-interop.test.ts`) constate
 * `grpcurl -version` et saute sans lui. La CI l'installe, version et somme
 * SHA-256 figées, dans le job d'intégration Linux
 * (`.github/workflows/node.js.yml`, étape « Installer grpcurl ») ; sur macOS et
 * Windows, son absence s'énonce par `NF_GATES_ALLOW=grpcurl`. En local :
 * `brew install grpcurl`, ou l'archive de la release.
 */
export const GRPCURL_EXPECTATION: GateExpectation = {
  label: "Interopérabilité gRPC — grpcurl réel",
  capability: "grpcurl",
  proof: "grpcurl",
};

/**
 * Lecture HLS par un VRAI lecteur — `ffmpeg` lit une playlist
 * `EXT-X-BYTERANGE` servie depuis la mémoire par `renderBytes` (#1146), saute
 * au milieu, et décode les mêmes images que la lecture du fichier local.
 *
 * Une CAPACITÉ de la machine : le banc
 * (`http/nodefony/tests/http/renderBytes.test.ts`) constate `ffmpeg -version`
 * et saute sans lui. La CI l'installe dans le job d'intégration Linux
 * (`.github/workflows/node.js.yml`, étape « Installer ffmpeg ») ; sur macOS et
 * Windows, son absence s'énonce par `NF_GATES_ALLOW=ffmpeg`. En local :
 * `brew install ffmpeg`, `apt install ffmpeg`, `winget install ffmpeg`.
 */
export const FFMPEG_EXPECTATION: GateExpectation = {
  label: "Lecture HLS par plages — ffmpeg réel",
  capability: "ffmpeg",
  proof: "lecture HLS par ffmpeg",
};

/** Famille d'un décor, pour le ranger dans l'onglet Décors de la console. */
export type TestbedFamily =
  "database" | "cache" | "observability" | "identity" | "network" | "messaging";

/** Un décor du catalogue : sa gate et ce qu'il faut pour le PRÉSENTER. */
export interface ITestbedEntry {
  /** Identifiant stable (clé JSON, ancre d'URL). */
  id: string;
  gate: EnvGate;
  family: TestbedFamily;
  /** À quoi il sert, en une phrase. */
  purpose: string;
  /**
   * Option de `test:all` qui joue ce décor dans une passe à part, quand aucune
   * suite ne le déclare (le décor partage une variable avec un autre, ou change
   * le démarrage de l'application entière).
   */
  phase?: string;
}

/**
 * Tous les décors du dépôt — le catalogue que l'onglet Décors présente.
 *
 * Distinct de {@link TEST_ALL_GATES} : un décor peut exister sans que la passe
 * par défaut le lève, et c'est précisément ce que l'onglet doit faire voir.
 */
export const TESTBED_CATALOG: readonly ITestbedEntry[] = [
  {
    id: "postgres",
    gate: PG_GATE,
    family: "database",
    purpose: "Exerce l'ORM drizzle contre un vrai PostgreSQL.",
  },
  {
    id: "mariadb",
    gate: MYSQL_GATE,
    family: "database",
    purpose: "Exerce drizzle contre MariaDB, dialecte MySQL.",
  },
  {
    id: "mysql",
    gate: MYSQL_COMMUNITY_GATE,
    family: "database",
    purpose:
      "Même variable que MariaDB, autre serveur : collation, bornes numériques et upsert ont déjà divergé.",
    phase: "--dialects",
  },
  {
    id: "mongo",
    gate: MONGO_GATE,
    family: "database",
    purpose:
      "Rejoue chaque store durable de mongoose contre un replica set réel.",
  },
  {
    id: "mongo-boot",
    gate: MONGO_BOOT_GATE,
    family: "database",
    purpose:
      "Démarre l'application entière sur MongoDB au lieu de la base par défaut.",
    phase: "--mongo",
  },
  {
    id: "redis",
    gate: REDIS_GATE,
    family: "cache",
    purpose:
      "Bus et stores partagés entre exemplaires : la promesse multi-pod du temps réel.",
  },
  {
    id: "loki",
    gate: LOKI_GATE,
    family: "observability",
    purpose: "Transport des journaux vers un Loki réel.",
  },
  {
    id: "opensearch",
    gate: OPENSEARCH_GATE,
    family: "observability",
    purpose: "Transport des journaux vers un OpenSearch réel.",
  },
  {
    id: "mailpit",
    gate: MAILPIT_GATE,
    family: "messaging",
    purpose:
      "Le canal courriel remet un vrai message à un serveur SMTP, relu par son API.",
  },
  {
    id: "keycloak",
    gate: KEYCLOAK_GATE,
    family: "identity",
    purpose:
      "Le client OAuth rencontre un vrai point de jeton : authentification cliente, claims, refus PKCE.",
  },
  {
    id: "proxy",
    gate: PROXY_GATE,
    family: "network",
    purpose:
      "Ce qu'un vrai proxy pose correspond-il à ce que le serveur attend ? Un mot de configuration renverse l'adresse du client.",
    // Passe à part : elle relance le serveur sur 0.0.0.0 (NF_BIND_ALL=1).
    phase: "--proxy",
  },
];

/**
 * Décors que `npm run test:all` lève dans sa passe par défaut.
 *
 * Loki et OpenSearch y sont pour la même raison que les bases : le cœur DÉCLARE
 * les attendre (`src/nodefony/vitest.config.ts`), donc une passe qui ne les lève
 * pas laisse quatre cas muets. Keycloak : le serveur de banc hérite de ses
 * variables, posées avant son démarrage — c'est par elles qu'il déclare son
 * fournisseur `keycloak`.
 */
export const TEST_ALL_GATES: readonly EnvGate[] = [
  PG_GATE,
  MYSQL_GATE,
  REDIS_GATE,
  MONGO_GATE,
  LOKI_GATE,
  OPENSEARCH_GATE,
  KEYCLOAK_GATE,
  MAILPIT_GATE,
];

/** Un outil du compose : aucun test ne l'exige, il sert l'humain. */
export interface IDevTool {
  service: string;
  label: string;
  what: string;
  /** Tâche unique, qui s'arrête d'elle-même : arrêtée n'est pas une panne. */
  oneShot?: boolean;
}

/** Services du compose qui ne sont pas des décors. */
export const DEV_TOOLS: readonly IDevTool[] = [
  { service: "grafana", label: "Grafana", what: "tableaux de Loki" },
  {
    service: "opensearch-dashboards",
    label: "OpenSearch Dashboards",
    what: "exploration des journaux",
  },
  {
    service: "opensearch-dashboards-init",
    label: "Import des tableaux OpenSearch",
    what: "passage unique au démarrage",
    oneShot: true,
  },
  {
    service: "browser",
    label: "Navigateur piloté",
    what: "mesure d'écran, intégration continue",
  },
  { service: "kafka", label: "Kafka", what: "bus d'événements" },
  { service: "redisinsight", label: "RedisInsight", what: "inspecter Redis" },
];

/**
 * Noms des services déclarés dans `docker/docker-compose.yml`.
 *
 * Lecture par motif, pas par un analyseur YAML : le fichier est le nôtre, et
 * ses services sont les clés indentées de deux espaces sous `services:`.
 *
 * @returns `[]` quand le compose est absent — le constat est alors vide, jamais une exception
 */
export function composeServices(): string[] {
  let yaml: string;
  try {
    yaml = readFileSync(join(REPO_ROOT, COMPOSE_FILE), "utf8");
  } catch {
    return [];
  }
  const names: string[] = [];
  let inServices = false;
  for (const line of yaml.split("\n")) {
    if (/^services:\s*$/.test(line)) {
      inServices = true;
      continue;
    }
    if (inServices && /^\S/.test(line) && !line.startsWith("#")) break;
    const m = inServices ? /^ {2}([A-Za-z0-9_.-]+):\s*$/.exec(line) : null;
    if (m?.[1]) names.push(m[1]);
  }
  return names;
}

/**
 * Ce qu'une config vitest déclare exiger : la liste de ses attentes, ou une
 * fonction appelée en fin de passe.
 */
export type GateExpectations =
  | ReadonlyArray<EnvGate | GateExpectation>
  | (() => ReadonlyArray<EnvGate | GateExpectation>);

/** Les variables manquantes (ou vides) d'une gate ; `[]` = gate satisfaite. */
function missingVars(gate: EnvGate): string[] {
  return gateEnv(gate).filter((name) => isBlank(name));
}

/** Une variable absente ou vide — « posée à vide » vaut absente. */
function isBlank(name: string): boolean {
  return (process.env[name] ?? "").trim() === "";
}

/**
 * Ce qu'une suite doit avoir exercé pour que son vert veuille dire quelque chose.
 *
 * Trois façons de l'exprimer, combinables :
 *
 * - `gate` — un décor d'infra ; ses variables doivent être posées ;
 * - `switch` — un interrupteur de coût ({@link OPT_IN_SWITCHES}) qui doit être ouvert ;
 * - `proof` — le motif d'un nom de test qui doit avoir PASSÉ.
 *
 * `proof` est ce qui distingue « le décor était là » de « le décor a servi ».
 * Les deux se trompent séparément : une URL peut être posée et mal formée, un
 * interrupteur ouvert sur une suite dont les cas ont été renommés.
 */
export interface GateExpectation {
  /** Décor d'infra requis — ses variables doivent être posées. */
  gate?: EnvGate;
  /** Interrupteur de coût requis (nom de la variable, ex. `"NF_RUN_CLUSTER_E2E"`). */
  switch?: string;
  /** Étiquette lisible ; par défaut celle de la gate ou le nom de l'interrupteur. */
  label?: string;
  /**
   * Motif(s) qu'au moins un test PASSÉ doit contenir dans son nom complet.
   * Plusieurs motifs = plusieurs preuves indépendantes, toutes exigées.
   */
  proof?: string | readonly string[];
  /**
   * Capacité de la MACHINE dont dépend la preuve — un outil système, pas une
   * variable (ex. `"pty"` : un pseudo-terminal piloté par `script`).
   *
   * Elle ne se pose pas, elle se CONSTATE dans le banc. Son nom sert de clé à
   * `NF_GATES_ALLOW` pour énoncer une absence voulue (une plateforme qui n'a pas
   * l'outil) : sans lui, une attente portée par la seule preuve ne pourrait être
   * écartée qu'en la retirant — c'est-à-dire en cessant de l'exiger partout.
   */
  capability?: string;
  /**
   * Commande qui ouvre RÉELLEMENT cette cible, quand ce n'est pas `npm test`.
   *
   * Le mode d'emploi affiché est lu par quelqu'un qui vient de voir un rouge :
   * l'envoyer sur une commande qui ne joue pas les bancs concernés lui fait
   * chercher là où il n'y a rien, et le message est cru PARCE QU'il est précis.
   * Nécessaire dès qu'une suite vit dans un lot à part (`vitest.<lot>.config.ts`).
   */
  command?: string;
}

/** Une attente non tenue, prête à être affichée. */
interface Unmet {
  label: string;
  /** Variables/interrupteurs absents. */
  missing: string[];
  /** Motifs sans aucun cas passé. */
  unproven: string[];
  /**
   * Capacité dont dépend la preuve : sans variable à constater, son absence ne
   * se distingue d'un cas raté qu'en la NOMMANT dans la cause.
   */
  capability?: string;
  /** Mode d'emploi copiable, quand une gate le fournit. */
  how: string[];
  /** Clés qui permettraient d'écarter cette attente via `NF_GATES_ALLOW`. */
  keys: string[];
}

/** Accepte la forme courte (`EnvGate` nue) comme la forme complète. */
export function asExpectation(
  entry: EnvGate | GateExpectation,
): GateExpectation {
  return "values" in entry ? { gate: entry } : entry;
}

/** Les clés par lesquelles `NF_GATES_ALLOW` peut écarter une attente. */
function expectationKeys(x: GateExpectation): string[] {
  const keys = x.gate ? gateEnv(x.gate) : [];
  if (x.switch) keys.push(x.switch);
  if (x.capability) keys.push(x.capability);
  return keys;
}

/** Les cibles que cette passe écarte SCIEMMENT (`NF_GATES_ALLOW`). */
function allowedKeys(): Set<string> {
  return new Set(
    (process.env.NF_GATES_ALLOW ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

/**
 * Attentes ponctuelles posées par un workflow, sans toucher à la configuration
 * du paquet : `NF_GATES_EXPECT="backoff NIST=1,NIST PARTAGÉ"`.
 *
 * Existe pour les preuves qui n'appartiennent PAS au paquet mais à la passe —
 * typiquement une sélection par `-t` dont le motif peut cesser de mordre après
 * un renommage, laissant vitest sortir 0 avec zéro cas exécuté.
 *
 * Le compte par défaut est 1 : la question posée est « ce cas a-t-il tourné »,
 * pas « combien de fois » — un plancher chiffré se périme au premier test ajouté.
 */
function envExpectations(): Array<{ pattern: string; min: number }> {
  return (process.env.NF_GATES_EXPECT ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((item) => {
      const at = item.lastIndexOf("=");
      if (at === -1) return { pattern: item, min: 1 };
      const min = Number.parseInt(item.slice(at + 1), 10);
      return Number.isFinite(min)
        ? { pattern: item.slice(0, at), min }
        : { pattern: item, min: 1 };
    });
}

/**
 * Rapporteur vitest qui clôt la suite par un état des cibles NON testées — et
 * qui **fait échouer la passe en intégration continue** quand l'une d'elles n'a
 * pas été exercée.
 *
 * Silencieux au sens strict quand tout est couvert : il confirme en une ligne
 * (l'information « les 3 dialectes ont tourné » vaut d'être affirmée, pas
 * seulement déduite d'une absence d'avertissement).
 *
 * Il ne lève JAMAIS : il pose `process.exitCode`. Une exception ici masquerait
 * le rapport de la suite elle-même, qui est ce qu'on est venu lire.
 *
 * @param entries - les cibles que CE paquet sait exercer, en {@link EnvGate}
 *   nue (décor seul) ou en {@link GateExpectation} (décor + preuve d'exécution).
 *   Une FONCTION est acceptée : elle est appelée à la fin de la passe, pas au
 *   chargement de la configuration — indispensable quand une attente dépend d'un
 *   fait CONSTATÉ au démarrage (le mode du serveur visé, sondé par un
 *   `globalSetup`, n'est pas connu quand vitest lit le fichier de configuration).
 * @returns un reporter à placer dans `test.reporters`.
 */
export function gateReporter(entries: GateExpectations) {
  /**
   * Vrai quand la passe a sélectionné ses cas par NOM (`-t`).
   *
   * Une telle passe n'exerce, par construction, qu'une fraction du paquet : lui
   * opposer les attentes du paquet la rendrait rouge à chaque fois, et le seul
   * moyen d'en sortir serait d'éteindre le rapporteur — c'est-à-dire de perdre
   * aussi `NF_GATES_EXPECT`, la seule chose qui protège une sélection (un motif
   * qui ne mord plus laisse vitest sortir 0 avec zéro cas exécuté). Les attentes
   * du PAQUET sont donc écartées ici, celles de la PASSE restent exigées.
   */
  let selective = false;
  return {
    onInit(vitest: unknown): void {
      try {
        const pattern = (
          vitest as { config?: { testNamePattern?: unknown } } | undefined
        )?.config?.testNamePattern;
        selective = pattern !== undefined && pattern !== null;
      } catch {
        // Forme interne inattendue : on préfère exiger que taire.
        selective = false;
      }
    },
    onTestRunEnd(testModules: ReadonlyArray<unknown>): void {
      const expectations = (
        typeof entries === "function" ? entries() : entries
      ).map(asExpectation);
      const skipped = countSkipped(testModules);
      const total = countAll(testModules);
      const allowed = allowedKeys();
      const blocking = (process.env.CI ?? "").trim() !== "";

      if (selective) {
        // Énoncé, jamais tu : une passe qui ne peut pas prouver la couverture du
        // paquet doit le DIRE, sinon son vert se lit comme celui d'une passe
        // complète — exactement le silence que ce rapporteur existe pour rompre.
        const expectFailures = evaluateEnvExpectations(testModules);
        if (expectFailures.length > 0) {
          reportUnmet([], expectFailures, [], skipped, total, blocking);
          if (blocking) process.exitCode = 1;
          return;
        }
        const motifs = envExpectations()
          .map((e) => `« ${e.pattern} »`)
          .join(", ");
        console.log(
          `\n\x1b[33m○ Sélection par nom (-t) : les attentes du paquet ne sont pas ` +
            `évaluées${motifs ? ` — attentes de la passe tenues : ${motifs}` : ""}.\x1b[0m`,
        );
        return;
      }

      // Une attente écartée par `NF_GATES_ALLOW` reste NOMMÉE : un choix énoncé
      // doit se lire dans le journal, sinon il redevient un oubli silencieux.
      const waived = expectations.filter((x) =>
        expectationKeys(x).some((k) => allowed.has(k)),
      );
      const examined = expectations.filter((x) => !waived.includes(x));
      const verdicts = examined.map(
        (x) => [x, evaluate(x, testModules)] as const,
      );
      const unmet = verdicts
        .map(([, u]) => u)
        .filter((u): u is Unmet => u !== null);
      // Une attente TENUE se nomme, qu'elle repose sur un décor (`gate`/`switch`)
      // ou sur la seule preuve qu'un cas a tourné (`proof`). Ne retenir que les
      // premières faisait afficher « cibles d'infra toutes exercées » à une passe
      // qui n'en déclare aucune — un message qui parle d'autre chose que de ce
      // qui vient d'être prouvé, donc un message qu'on apprend à ne plus lire.
      const met = verdicts
        .filter(([x, u]) => u === null && (x.gate ?? x.switch ?? x.proof))
        .map(([x]) => x);
      /** Vrai si au moins une attente tenue repose sur un vrai décor d'infra. */
      const anyInfra = met.some((x) => x.gate ?? x.switch);
      const expectFailures = evaluateEnvExpectations(testModules);

      if (unmet.length > 0 || expectFailures.length > 0) {
        reportUnmet(unmet, expectFailures, waived, skipped, total, blocking);
        if (blocking) process.exitCode = 1;
        return;
      }

      {
        // Rien de déclaré, rien à dire. Une suite qui ne dépend d'aucune cible
        // (le rapporteur n'est là que pour `NF_GATES_EXPECT`) ne doit pas se
        // voir affirmer que « tout a été exercé » : ce serait vrai au sens
        // logique et faux au sens utile, et un tel message finit par être lu
        // comme une preuve alors qu'il n'en porte aucune.
        const envExpected = envExpectations();
        if (expectations.length === 0 && envExpected.length === 0) return;

        // Aucune cible d'infra déclarée : ce qui vient d'être tenu, ce sont les
        // attentes de la PASSE. Le dire autrement ferait porter au décor une
        // preuve qu'il n'a pas fournie.
        if (expectations.length === 0) {
          const motifs = envExpected.map((e) => `« ${e.pattern} »`).join(", ");
          console.log(
            `\n\x1b[32m✔ Attentes de la passe tenues : ${motifs}.\x1b[0m`,
          );
          return;
        }

        const names = met.map(expectationLabel).join(", ");
        // Une exemption qui ne se voit plus est une exemption qu'on n'ôte
        // jamais : `NF_GATES_ALLOW` posé une fois dans un workflow y resterait
        // pour toujours, et « toutes exercées » deviendrait faux en silence.
        const head = waived.length
          ? `\n\x1b[32m✔ Cibles exercées${names ? ` : ${names}` : ""}.\x1b[0m` +
            `\n\x1b[33m  ○ écartées sciemment (NF_GATES_ALLOW) : ${waived.map(expectationLabel).join(", ")}\x1b[0m`
          : anyInfra
            ? `\n\x1b[32m✔ Cibles d'infra toutes exercées${names ? ` : ${names}` : ""}.\x1b[0m`
            : `\n\x1b[32m✔ Attentes tenues${names ? ` : ${names}` : ""}.\x1b[0m`;
        // L'infra n'est qu'une des deux façons de rester muet. Des tests peuvent
        // dormir derrière un INTERRUPTEUR DE COÛT (`NF_RUN_PERF`, `NF_RUN_CLUSTER_E2E`…),
        // fermé à raison mais dont le silence ressemble trait pour trait à une
        // suite complète. Annoncer « toutes exercées » en laissant N tests sautés
        // sans un mot, c'est signer un vert qu'on n'a pas gagné.
        const closed = OPT_IN_SWITCHES.filter(
          (sw) => !(process.env[sw.env] ?? "").trim(),
        );
        if (skipped === 0 || closed.length === 0) {
          console.log(head);
          return;
        }
        const pctSkipped = total > 0 ? Math.round((skipped / total) * 100) : 0;
        console.log(
          [
            head,
            `\x1b[33m  …mais ${skipped} test(s) sur ${total} n'ont pas tourné (${pctSkipped} %) — interrupteurs fermés :\x1b[0m`,
            ...closed.map(
              (sw) => `      \x1b[2m○ ${sw.env.padEnd(18)} ${sw.what}\x1b[0m`,
            ),
            `      \x1b[2m→ ${closed.map((c) => `${c.env}=1`).join(" ")} npm test\x1b[0m`,
          ].join("\n"),
        );
        return;
      }
    },
  };
}

/** L'étiquette lisible d'une attente. */
function expectationLabel(x: GateExpectation): string {
  return x.label ?? x.gate?.label ?? x.switch ?? "cible sans nom";
}

/** Les motifs d'une attente, sous forme de liste. */
function proofsOf(x: GateExpectation): string[] {
  if (!x.proof) return [];
  return typeof x.proof === "string" ? [x.proof] : [...x.proof];
}

/**
 * Confronte une attente à la passe qui vient de finir.
 *
 * @returns `null` si l'attente est tenue, sinon ce qui manque.
 */
function evaluate(
  x: GateExpectation,
  testModules: ReadonlyArray<unknown>,
): Unmet | null {
  const missing = x.gate ? missingVars(x.gate) : [];
  if (x.switch && isBlank(x.switch)) missing.push(x.switch);

  // Les preuves ne sont cherchées que si le décor est là : quand la variable
  // manque, exiger EN PLUS le motif noierait la cause sous sa conséquence.
  const unproven =
    missing.length === 0
      ? proofsOf(x).filter((p) => countPassedMatching(testModules, p) === 0)
      : [];

  if (missing.length === 0 && unproven.length === 0) return null;
  return {
    label: expectationLabel(x),
    missing,
    unproven,
    ...(x.capability ? { capability: x.capability } : {}),
    how: x.gate
      ? gateHow(x.gate)
      : x.switch
        ? [`${x.switch}=1 ${x.command ?? "npm test"}`]
        : [],
    keys: expectationKeys(x),
  };
}

/** Les attentes `NF_GATES_EXPECT` non tenues par cette passe. */
function evaluateEnvExpectations(
  testModules: ReadonlyArray<unknown>,
): string[] {
  return envExpectations()
    .map(({ pattern, min }) => {
      const seen = countPassedMatching(testModules, pattern);
      return seen >= min
        ? null
        : `« ${pattern} » — ${seen} cas passé(s) au lieu de ${min} attendu(s)`;
    })
    .filter((m): m is string => m !== null);
}

/**
 * Le bloc de fin de passe quand une cible n'a pas été exercée.
 *
 * @param blocking - `true` en intégration continue : le vocabulaire devient
 *   celui d'un échec, parce que c'en est un.
 */
function reportUnmet(
  unmet: readonly Unmet[],
  expectFailures: readonly string[],
  waived: readonly GateExpectation[],
  skipped: number,
  total: number,
  blocking: boolean,
): void {
  const color = blocking ? "\x1b[31m" : "\x1b[33m";
  const bar = "─".repeat(72);
  const count = unmet.length + expectFailures.length;
  const lines: string[] = [
    "",
    `${color}${bar}`,
    blocking
      ? `✗ COUVERTURE INCOMPLÈTE — ${count} cible(s) n'ont PAS été exercées`
      : `⚠  COUVERTURE PARTIELLE — ${count} cible(s) n'ont PAS été testées`,
    bar + "\x1b[0m",
  ];

  for (const u of unmet) {
    const proofs = u.unproven.map((p) => `« ${p} »`).join(", ");
    const cause = u.missing.length
      ? `${u.missing.join(", ")} absente(s)`
      : u.capability
        ? `capacité « ${u.capability} » absente de cette machine, ou AUCUN cas passé pour ${proofs}`
        : `décor présent mais AUCUN cas passé pour ${proofs}`;
    lines.push(`  \x1b[1m${u.label}\x1b[0m — ${cause}`);
    for (const how of u.how) lines.push(`      ${how}`);
    lines.push("");
  }

  for (const failure of expectFailures) {
    lines.push(`  \x1b[1mNF_GATES_EXPECT\x1b[0m — ${failure}`);
    lines.push(
      "      \x1b[2mle motif de sélection ne mord plus (cas renommé ou déplacé)\x1b[0m",
    );
    lines.push("");
  }

  if (waived.length > 0) {
    lines.push(
      `  \x1b[2m○ écartées sciemment (NF_GATES_ALLOW) : ${waived.map(expectationLabel).join(", ")}\x1b[0m`,
    );
  }
  if (skipped > 0) {
    const pct = total > 0 ? Math.round((skipped / total) * 100) : 0;
    lines.push(
      `  ${color}${skipped} test(s) sur ${total} n'ont pas été exécutés (${pct} %).\x1b[0m`,
    );
  }
  lines.push(
    blocking
      ? "  \x1b[2mUn test skippé compte comme vert : cette passe échoue pour que ce vert ne mente pas.\x1b[0m\n" +
          `  \x1b[2mSi cette absence est VOULUE, énoncez-la : NF_GATES_ALLOW=${unmet.flatMap((u) => u.keys).join(",") || "<VARIABLE>"}\x1b[0m`
      : "  \x1b[2mUn test skippé compte comme vert : ce succès ne dit rien de ces cibles.\x1b[0m",
  );
  lines.push(`${color}${bar}\x1b[0m`);
  console.log(lines.join("\n"));
}

/**
 * Le nombre de cas PASSÉS dont le nom complet contient `pattern`.
 *
 * Toute surprise de forme rend 0 — ce qui rend l'attente non tenue, donc
 * bruyante. Un rapporteur d'honnêteté ne doit jamais se taire par accident.
 */
function countPassedMatching(
  testModules: ReadonlyArray<unknown>,
  pattern: string,
): number {
  let n = 0;
  for (const mod of testModules) {
    const children = (mod as { children?: { allTests?: unknown } }).children;
    const allTests = children?.allTests;
    if (typeof allTests !== "function") continue;
    try {
      for (const test of allTests.call(children, "passed") as Iterable<{
        fullName?: string;
      }>) {
        if ((test.fullName ?? "").includes(pattern)) n++;
      }
    } catch {
      // Module non collecté (échec d'import) → rien à compter ici.
    }
  }
  return n;
}

/** Compte les cas skippés, sans dépendre de la forme interne d'un module. */
function countSkipped(testModules: ReadonlyArray<unknown>): number {
  return countBy(testModules, "skipped");
}

/** Compte tous les cas collectés (exécutés ou non). */
function countAll(testModules: ReadonlyArray<unknown>): number {
  return countBy(testModules, undefined);
}

/**
 * Parcourt les modules via l'API publique `children.allTests(state?)`. Toute
 * surprise de forme (version de vitest, module non collecté) rend `0` plutôt que
 * de faire échouer la fin de suite : ce rapporteur ne doit JAMAIS être la cause
 * d'un échec — son rôle est d'informer.
 */
function countBy(
  testModules: ReadonlyArray<unknown>,
  state: "skipped" | undefined,
): number {
  let n = 0;
  for (const mod of testModules) {
    const children = (mod as { children?: { allTests?: unknown } }).children;
    const allTests = children?.allTests;
    if (typeof allTests !== "function") continue;
    try {
      for (const _ of allTests.call(children, state) as Iterable<unknown>) n++;
    } catch {
      // Module non collecté (échec d'import) → rien à compter ici.
    }
  }
  return n;
}
