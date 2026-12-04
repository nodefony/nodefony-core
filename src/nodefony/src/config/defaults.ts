/**
 * DÉFAUTS FRAMEWORK de la configuration d'application.
 *
 * C'est ce qui rend `nodefony.config.ts` minuscule : tout ce que l'app n'écrit
 * pas vient d'ici (deep-merge au `defineConfig().resolve()`). Avant ce chantier,
 * ces valeurs étaient écrites EN DUR dans le `config.ts` de chaque app — donc
 * subies et dupliquées. Elles sont désormais centralisées + figées par un golden
 * test (anti-drift comportemental).
 *
 * Principes :
 *  - **Statique uniquement** : aucune valeur dépendante de l'env ou du kernel ici.
 *    Les valeurs env-dépendantes (driver de log selon `NF_LOG_DRIVER`, URLs Loki…)
 *    sont superposées par le catalogue `defineEnv` (Lot 2) / par l'app.
 *  - **Prod-safe par défaut** (le runtime par défaut est `production`) : `debug:[]`,
 *    `domain:"localhost"`.
 *  - **AUCUN array non-vide** : le deep-merge (`extend(true, …)`) fusionne les arrays
 *    par index ; garder les defaults d'array vides garantit qu'un array user les
 *    REMPLACE proprement. Invariant vérifié par test (`defineConfig.test.ts`).
 *  - **Pas de défaut pour les champs « propriété de l'app » ou pilotés ailleurs** :
 *    `App`/identité (app), `orm` (chantier ORM : forme `{driver}` multi-ORM),
 *    `domainCheck`/`domainAlias` (validation Host, off par défaut — opt-in app/sécu,
 *    en cours de consolidation avec `http.trustedHosts`), `cluster` (`resolveTopology`).
 *  - **Aucun fossile legacy** : pas de `watch` (watch Rollup runtime retiré, dev =
 *    DevSupervisor) ni de `devServer` (config webpack legacy ; Phase 14 = Vite côté
 *    module frontend).
 */
import { DEFAULT_LOCALE } from "../runtime/locale";
import type { ResolvedAppConfig } from "./types";

/**
 * Configuration framework par défaut, fusionnée sous la config de l'app au boot.
 * Ne JAMAIS muter à l'exécution (le merge `extend(true, {}, defaultAppConfig, …)`
 * clone ; l'invariant d'immutabilité est couvert par test).
 */
export const defaultAppConfig: ResolvedAppConfig = {
  // Aucun module par défaut : l'app déclare son manifeste (array vide = remplaçable).
  modules: [],

  // ── Application ──
  locale: DEFAULT_LOCALE,
  templating: "eta",
  // Pas de défaut ici : sans choix écrit, le gestionnaire se DÉDUIT du verrou
  // (cf `resolvePackageManager`) — un défaut posé masquerait le projet pnpm.

  // ── Cycle de vie ──
  // Deadline GLOBALE du shutdown : filet anti-listener-pendu de Kernel.terminate
  // (sortie forcée code 1 au-delà). Garder < grace period orchestrateur (30 s k8s).
  shutdownDeadline: 15_000,

  // ── Réseau ──
  // `domain` = adresse d'écoute (Kernel.setDomain). La validation Host
  // (`domainCheck`/`domainAlias` vs `http.trustedHosts`) est opt-in app/sécu.
  domain: "localhost",
  // `false` = comportement INCHANGÉ (la barrière `Host` reste opt-in), mais la
  // clé EXISTE — et c'est tout l'objet de cette ligne : les surcharges
  // `NF__APP__*` n'écrivent que sur des chemins déjà présents. Sans elle,
  // `NF__APP__DOMAINCHECK=true` était accepté sans effet, et la barrière
  // `trustedHosts` restait inatteignable pour qui déploie par variables
  // d'environnement — c'est-à-dire derrière un frontal, là où elle sert.
  // Même raison que `timing.enabled` plus bas.
  domainCheck: false,
  servers: {
    statics: true,
    http: { port: 5151 },
    https: { port: 5152, protocol: "2.0" },
    // Présent dans les défauts pour que `NF__APP__SERVERS__H2C__ENABLED` existe :
    // un override d'environnement n'écrit que sur un chemin déjà déclaré.
    h2c: { enabled: false, port: 5153 },
    ws: {},
    wss: {},
  },

  // ── Chronométrage des requêtes (durée → journal d'accès ; phases → waterfall) ──
  // `enabled: null` = PAS D'AVIS, et c'est délibéré : la règle d'environnement
  // s'applique alors (`resolveTimingMode`, @nodefony/http) — la durée partout, les
  // phases hors production. Un `false` en dur ici couperait TOUT, développement
  // compris : le Playground, la debug bar et le profiler perdraient leur matière, la
  // ligne d'accès sa durée. La clé doit néanmoins EXISTER : les overrides
  // `NF__APP__*` n'écrivent que sur des chemins déjà présents → sans elle, aucun moyen
  // d'allumer la sonde en production pour un diagnostic (`NF__APP__TIMING__ENABLED=true`).
  timing: { enabled: null, verbose: false, tooling: false },

  // ── Observabilité (valeurs statiques ; env-dépendances superposées par defineEnv) ──
  log: {
    active: true,
    debug: [],
    requestFormat: "auto",
    buffered: "auto",
    driver: "stdout",
    format: "text",
    file: { sync: false },
    // `auto` : le driver de relecture s'adapte au mode de lancement au boot
    // (mono → `memory` ; worker de cluster → `cluster-file`, vue unifiée). Une
    // valeur explicite (memory/file/loki/…) surcharge et fige ce choix.
    queryDriver: "auto",
  },
};
