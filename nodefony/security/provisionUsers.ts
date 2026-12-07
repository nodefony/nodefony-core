import {
  Module,
  resolveAutoStore,
  resolveExplicitStore,
  storeConnectivity,
  durableStoreRemedy,
} from "nodefony";
import { ormRegistry } from "@nodefony/orm-core";
import {
  InMemoryUserRepository,
  UserService,
  listUserStores,
  seedAccount,
} from "@nodefony/user";
import type { IPasswordEncoder, SeedLog } from "@nodefony/user";
import { DrizzleUserRepository } from "@nodefony/drizzle";
import type { DrizzleOrm } from "@nodefony/drizzle";
import { env } from "../../env";
import {
  ADMIN_DEV_ROLES,
  ADMIN_IDENTIFIER,
  ADMIN_PROD_ROLES,
  DEV_USERS_INMEMORY,
  USER_IDENTIFIER,
  USER_ROLES,
} from "./devUsers";

const LOG_CTX = "USERS";

/**
 * Enregistre la résolution de la brique « user » dans le registre du kernel — au
 * MÊME titre que les 7 autres briques de persistance (token/session/audit…), pour
 * qu'elle apparaisse dans l'écran Studio « Stores » avec `configured` (la valeur
 * `NF_USER_STORE`, souvent `auto`), la provenance dérivée, les backends disponibles
 * et l'emplacement physique. `provisionUsers` est le SEUL endroit qui connaît à la
 * fois le choix configuré, le backend résolu et l'ORM (donc le fichier `.db`).
 *
 * @param module - module applicatif (porte le kernel).
 * @param configured - valeur brute `NF_USER_STORE` (`auto`/`drizzle`/`mongoose`/`memory`).
 * @param resolved - backend réellement branché.
 * @param reason - explication lisible de la résolution.
 * @param location - emplacement physique (fichier `.db` drizzle), `undefined` sinon.
 * @param connector - connecteur ORM qui porte la table, `undefined` en mémoire.
 */
function registerUserResolution(
  module: Module,
  configured: string,
  resolved: string,
  reason: string,
  location?: string,
  connector?: string,
): void {
  module.kernel?.registerStoreResolution({
    brick: "user",
    nature: "durable",
    configured,
    resolved,
    available: listUserStores(),
    reason,
    configPath: "NF_USER_STORE",
    location,
    connector,
  });
}

/**
 * Pose le service applicatif `"users"` (source d'identité du firewall) dans le
 * container, au démarrage de l'app (`App.onKernelReady`).
 *
 * **C'est la responsabilité de l'application, pas du framework** : `@nodefony/security`
 * sait *authentifier*, mais c'est l'app qui décide *qui* sont ses utilisateurs et
 * *où* ils sont stockés. Sans ce service, toute l'auth (mot de passe, JWT, social)
 * échoue — c'était le bug : seul le module test (dev-only) le posait, donc l'auth
 * était morte en production.
 *
 * Dépôt choisi par `NF_USER_STORE` :
 * - `auto` (défaut) : suit l'infra database déclarée (`NF_DATABASE_URL` SQL →
 *   drizzle, mongo → mongoose), repli `drizzle` (SQL local — les comptes doivent
 *   survivre au restart, jamais de repli memory silencieux) ;
 * - `drizzle` : persistance SQL réelle (connecteur `"default"`, entité `User`
 *   auto-enregistrée par le module @nodefony/drizzle sur la variante du
 *   dialecte configuré — `registerStores.ts`) + seed idempotent ;
 * - `mongoose` : persistance MongoDB (connecteur `"nodefony"` du module
 *   `@nodefony/mongoose` — chargé dans le manifeste, sinon échec franc) ;
 * - `memory` : annuaire volatil (tests de charge sans I/O SQLite, scripts, tests manuels).
 *
 * Idempotent et non destructif : si un annuaire `"users"` est déjà présent
 * (fixture d'un autre module), il n'est pas remplacé.
 *
 * @param module - le module applicatif (la racine `App`) — fournit container, kernel, log.
 */
export async function provisionUsers(module: Module): Promise<void> {
  const container = module.container;
  if (!container || container.has("users")) {
    return;
  }

  // L'encodeur est posé par le firewall (pont config.encoders → défaut Argon2id),
  // en dev ET en prod. Son absence = pont rompu → échec franc (pas de fallback muet).
  const encoder = container.get<IPasswordEncoder>("passwordEncoder");
  if (!encoder) {
    throw new Error(
      `provisionUsers: service "passwordEncoder" absent du container — le firewall ` +
        `n'a pas exécuté le pont config.encoders (module @nodefony/security chargé ?).`,
    );
  }

  // `auto` = suivre l'infra database déclarée ; repli drizzle (persistant — un
  // annuaire memory silencieux perdrait les inscriptions). Valeur explicite gagne.
  const configured = env.NF_USER_STORE;
  let store: string = configured;
  let reason: string;
  if (store !== "auto") {
    // Même règle que les briques du framework : un run sans `externalServices`
    // n'ouvre pas un dépôt connecté, même choisi explicitement.
    const explicit = resolveExplicitStore(
      configured,
      listUserStores(),
      storeConnectivity(module.kernel),
    );
    store = explicit.store;
    reason = `NF_USER_STORE="${configured}" — ${explicit.reason}.`;
  } else {
    const resolution = resolveAutoStore(
      "durable",
      module.kernel?.infra ?? { database: null, cache: null, logs: null },
      ["drizzle", "mongoose", "memory"],
      "drizzle",
      storeConnectivity(module.kernel),
    );
    store = resolution.store;
    reason = `NF_USER_STORE=auto → "${store}" (${resolution.reason}).`;
    module.log(reason, "INFO", LOG_CTX);
  }

  if (store === "memory") {
    // Prod-guard : annuaire VOLATIL (comptes de fixture dev) — toute inscription
    // est perdue au redémarrage. Choix explicite (NF_USER_STORE), donc WARNING
    // appuyé plutôt que refus : un banc éphémère prod reste légitime.
    if (module.kernel?.environment === "production") {
      module.log(
        `NF_USER_STORE=memory en PRODUCTION — annuaire utilisateurs volatil : comptes ` +
          `perdus au redémarrage, non partagés entre pods. ` +
          durableStoreRemedy(storeConnectivity(module.kernel)),
        "WARNING",
        LOG_CTX,
      );
    }
    // Annuaire volatil : seedé par construction (hashs pré-calculés) → 0 coût au boot.
    container.set(
      "users",
      new UserService(
        new InMemoryUserRepository(DEV_USERS_INMEMORY),
        encoder,
        container,
      ),
    );
    module.log(
      `Service "users" = InMemoryUserRepository (NF_USER_STORE=memory) — ` +
        `comptes de fixture dev, volatils.`,
      "INFO",
      LOG_CTX,
    );
    // Volatil → aucun emplacement physique (RAM).
    registerUserResolution(module, configured, "memory", reason);
    return;
  }

  if (store === "mongoose") {
    // Import dynamique : ne tire @nodefony/mongoose que si le dépôt mongo est
    // réellement choisi (le module reste opt-in dans le manifeste).
    const { MongooseUserRepository } = await import("@nodefony/mongoose");
    // `get()` LÈVE sans ORM : `has()` d'abord, pour garder le message qui
    // nomme le manifeste.
    if (!ormRegistry.has("nodefony")) {
      throw new Error(
        `provisionUsers: NF_USER_STORE=mongoose mais l'ORM "nodefony" est absent ` +
          `du registre — le module @nodefony/mongoose est-il chargé dans le manifeste ?`,
      );
    }
    const orm = ormRegistry.get("nodefony");
    const users = new UserService(
      MongooseUserRepository.from(
        orm as Parameters<typeof MongooseUserRepository.from>[0],
      ),
      encoder,
      container,
    );
    container.set("users", users);
    // Backend RÉSEAU (MongoDB) → emplacement = l'infra déclarée, surfacée à part.
    registerUserResolution(
      module,
      configured,
      "mongoose",
      reason,
      undefined,
      orm.name,
    );
    await seedPersistentUsers(users, module, "Mongoose");
    return;
  }

  // Drizzle : persistance SQL. ⚠️ Le commentaire d'origine affirmait que
  // « le DrizzleService a connecté l'ORM à onBoot » — ce n'est PLUS vrai : un
  // run qui ne déclare pas `externalServices` enregistre l'ORM SANS le
  // connecter. `resolveAutoStore` ne rend donc « drizzle » que pour un run qui
  // se connecte, ou sur demande EXPLICITE — et dans ce dernier cas l'échec ci-
  // dessous est franc, ce qui est le comportement voulu (une demande non
  // honorable ne se remplace pas en silence).
  const orm = ormRegistry.get("default") as DrizzleOrm;
  const users = new UserService(
    DrizzleUserRepository.from(orm),
    encoder,
    container,
  );
  container.set("users", users);
  // Emplacement physique = base SQLite du connecteur "default" (var/databases/…).
  registerUserResolution(
    module,
    configured,
    "drizzle",
    reason,
    orm.location,
    orm.name,
  );
  await seedPersistentUsers(users, module, "Drizzle");
}

/**
 * Seed idempotent de la base Drizzle. Crée les comptes manquants seulement —
 * la règle vit dans `@nodefony/user` (`seedAccount`) : un compte existant n'est
 * jamais réécrit, et une variable de mot de passe alors ignorée s'annonce en
 * `NOTICE`.
 *
 * - **PROD** : aucun mot de passe par défaut (un défaut écrit dans le code est
 *   public). Un admin n'est seedé QUE si `NF_ADMIN_PASSWORD` est fourni
 *   (gestionnaire de secrets) ; sinon, avertissement et aucun compte créé.
 * - **DEV** : comptes de fixture connus (`admin`/`user`, mot de passe
 *   `secret-de-dev-42` par défaut — {@link DEV_FIXTURE_PASSWORD} —, surchargeable
 *   via `.env` AVANT la création du compte) → bancs d'intégration out-of-the-box.
 *
 * @param users - service utilisateur déjà branché sur un dépôt persistant.
 * @param module - module applicatif (pour les logs + l'environnement).
 * @param backend - nom du dépôt (affichage log uniquement).
 */
async function seedPersistentUsers(
  users: UserService,
  module: Module,
  backend: string,
): Promise<void> {
  const isProd = module.kernel?.environment === "production";
  const log: SeedLog = (message, severity) =>
    module.log(message, severity, LOG_CTX);

  if (isProd) {
    const outcome = await seedAccount(
      users,
      {
        identifier: ADMIN_IDENTIFIER,
        roles: ADMIN_PROD_ROLES,
        envVar: "NF_ADMIN_PASSWORD",
        envValue: env.NF_ADMIN_PASSWORD,
        fallbackPassword: null,
        admin: true,
      },
      log,
    );
    if (outcome === "no-password") {
      module.log(
        `Aucun admin et NF_ADMIN_PASSWORD non défini → aucun compte seedé. Créez-en ` +
          `un (\`nodefony security:user:add\`) ou définissez NF_ADMIN_PASSWORD ` +
          `(gestionnaire de secrets).`,
        "WARNING",
        LOG_CTX,
      );
    } else if (outcome === "created") {
      module.log(
        `Admin de production seedé (mot de passe via NF_ADMIN_PASSWORD).`,
        "INFO",
        LOG_CTX,
      );
    }
    return;
  }

  // DEV — comptes de fixture (idempotents : créés seulement si absents).
  await seedAccount(
    users,
    {
      identifier: ADMIN_IDENTIFIER,
      roles: ADMIN_DEV_ROLES,
      envVar: "NF_ADMIN_PASSWORD",
      envValue: env.NF_ADMIN_PASSWORD,
      fallbackPassword: DEV_FIXTURE_PASSWORD,
      admin: true,
    },
    log,
  );
  await seedAccount(
    users,
    {
      identifier: USER_IDENTIFIER,
      roles: USER_ROLES,
      envVar: "NF_USER_PASSWORD",
      envValue: env.NF_USER_PASSWORD,
      fallbackPassword: DEV_FIXTURE_PASSWORD,
    },
    log,
  );
  module.log(
    `Comptes de fixture dev prêts (${ADMIN_IDENTIFIER} + ${USER_IDENTIFIER}) — dépôt ${backend}.`,
    "INFO",
    LOG_CTX,
  );
}

/**
 * Mot de passe des comptes de fixture en DÉVELOPPEMENT.
 *
 * Il doit passer la politique de `@nodefony/user` — `passwordPolicy.test.ts` le
 * relit ici même et le confronte à la politique. Sans ce contrôle, le dépôt
 * échouerait son propre semis au premier durcissement de la règle : c'est
 * exactement ce qui est arrivé à l'application générée, dont le défaut était
 * `admin`, refusé parce qu'il contient l'identifiant du compte.
 */
export const DEV_FIXTURE_PASSWORD = "secret-de-dev-42";
