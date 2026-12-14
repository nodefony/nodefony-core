import {
  NODEFONY_CHANNEL_NAMESPACE,
  PLATFORM_CHANNELS,
  PLATFORM_INBOUND,
  startsWithCI,
} from "nodefony";
import type {
  FrameAuthorizer,
  IChannelPolicies,
  IChannelPolicy,
  IRealtimeToken,
} from "./realtimeContracts";
import type { ISecurityZone } from "@nodefony/http";

/**
 * Surface MINIMALE du firewall consommée par le verrou de frame : matcher une
 * zone par pathname ET vérifier un rôle (hiérarchie comprise). `Firewall` la
 * satisfait structurellement (`matchPath` + `hasRole` délégué au
 * `RoleHierarchyWalker`) — typage local pour éviter un cycle d'import
 * `firewall.ts` ↔ `frameAuthorizer.ts`.
 */
export interface IFrameAuthorizerFirewall {
  matchPath(
    pathname: string,
    host?: string,
  ): { readonly security: boolean } | null;
  /** `true` si l'un des rôles de l'utilisateur couvre `required` (via hiérarchie). */
  hasRole(userRoles: readonly string[], required: string): boolean;
}

/**
 * Source des politiques de canal DÉCLARÉES côté métier (`@RealtimeChannel`) —
 * miroir partiel du `realtimeService`. `resolveChannelPolicy` est optionnel : un
 * hub d'une version antérieure ne l'expose pas (traité comme « pas de politique
 * métier »).
 */
export interface IChannelPolicyResolver {
  resolveChannelPolicy?(channel: string): IChannelPolicy | null;
  /**
   * Lecture ET écriture distincte d'un nom, en une résolution (ADR-0022 §6,
   * décision 1 quater). Préférée quand elle existe ; un hub d'une version
   * antérieure ne l'expose pas, et ne porte alors aucune écriture distincte.
   */
  resolveChannelPolicies?(channel: string): IChannelPolicies | null;
}

/**
 * Règle de canal **système** (plateforme) — un préfixe de namespace réservé et
 * la politique qui s'y applique. Plancher NON contournable par une déclaration
 * métier (un controller user ne doit pas exposer `syslog:`). Surchargeable par
 * la config (`defineSecurityConfig().realtimeChannels`).
 */
export interface ISystemChannelRule {
  readonly prefix: string;
  readonly policy: IChannelPolicy;
}

/**
 * Rapporteur de refus de frame (journal d'audit P6.14) — invoqué UNIQUEMENT
 * quand le verrou refuse une frame (cold-path : frames refusées rares). Le
 * chemin autorisé (`return true`) ne l'appelle JAMAIS → 0 allocation sur le
 * hot-path WS. Le firewall fournit l'implémentation (closure sur son container) ;
 * absent par défaut (verrou pur, testable sans audit).
 *
 * @param surface - cible refusée : pont socket (`api.request`) ou canal
 *   (subscribe/inbound).
 * @param target  - pathname (api.request) ou nom de canal refusé.
 * @param reason  - raison machine stable (`zone_protected` | `channel_policy`
 *   | `channel_write_policy` — l'écriture distincte du canal a refusé, la
 *   lecture était satisfaite | `zone_roles` — les règles du nom ne tranchant
 *   pas le rôle, ceux de la zone d'entrée manquent au jeton).
 * @param token   - jeton WS de l'acteur (lu pour `getUserIdentifier()`).
 */
export type FrameDenyReporter = (
  surface: "api.request" | "channel",
  target: string,
  reason: string,
  token: IRealtimeToken,
) => void;

/**
 * Politique système par défaut des canaux d'**introspection serveur** : réservés
 * à l'exploitant de l'INSTANCE, pas à l'administrateur d'une application.
 *
 * Ce que ces canaux exposent est l'état du **processus** — journaux, base,
 * métriques, supervision, et jusqu'au déclenchement d'un ramasse-miettes
 * bloquant. C'est l'échelle PLATEFORME, celle que le préfixe `ROLE_NODEFONY_*`
 * désigne : le seul rôle qui traverse l'isolation entre organisations
 * clientes. Un `ROLE_ADMIN` est, lui, destiné à être scopé à une organisation ;
 * le jour où plusieurs partagent une instance, il aurait lu la supervision du
 * processus qui les héberge toutes.
 *
 * Le canal d'audit ({@link SECURITY_CHANNEL_POLICY}) partage désormais cette
 * échelle — il ne se distingue plus par le rôle, mais par ce qu'il contient.
 *
 * Surchargeable finement par `realtimeChannels` : une application qui veut
 * ouvrir un de ces canaux à un rôle d'organisation le DÉCLARE, elle ne l'hérite
 * pas.
 */
export const SYSTEM_CHANNEL_POLICY: IChannelPolicy = {
  authenticated: true,
  roles: ["ROLE_NODEFONY_ADMIN"],
};

/**
 * Namespace d'introspection serveur (observabilité) — s'y abonner expose l'état
 * interne du pod : journaux (`nodefony:syslog`), base (`nodefony:orm:*`), métriques
 * et supervision (`nodefony:dashboard`, `nodefony:supervision@<pid>`), sonde de la
 * socket (`nodefony:socket`), contrôle du pod (`nodefony:kernel:gc` force un GC
 * bloquant). Liste extensible via la config. Convention transverse Nodefony :
 * `<module>:health` / `<module>:stats` (gérée à part dans {@link matchSystemPolicy}).
 *
 * ⚠️ Couplage ASSUMÉ : security connaît le namespace système de la plateforme
 * (c'est son rôle de définir la politique) — mais il ne le REDÉCLARE pas : la
 * constante vient du cœur, comme côté hub.
 */
export const DEFAULT_SYSTEM_PREFIXES = [NODEFONY_CHANNEL_NAMESPACE] as const;

/**
 * Plancher des canaux de **sécurité** (`nodefony:audit`) : réservé à l'exploitant
 * de l'instance (`ROLE_NODEFONY_ADMIN`). Même échelle que
 * {@link SYSTEM_CHANNEL_POLICY} — le journal d'audit du pod n'est pas plus
 * exposé que sa supervision, et aucun des deux ne se lit avec un rôle
 * d'organisation. Cohérent avec le plan d'administration HTTP de l'audit
 * (`SecurityAdminApi`, même rôle).
 *
 * Multi-tenant (futur) : `nodefony:audit` reste un canal **plateforme** (pod),
 * jamais exposé à un user tenant ; l'événement portera le `tenantId` (via l'ALS)
 * pour permettre un filtrage par tenant quand le chantier multi-tenant arrivera.
 */
export const SECURITY_CHANNEL_POLICY: IChannelPolicy = {
  authenticated: true,
  roles: ["ROLE_NODEFONY_ADMIN"],
};

/**
 * Politique du canal **MONTANT** des journaux du navigateur
 * ({@link PLATFORM_INBOUND.syslogUplink}) : authentifié, sans rôle particulier.
 *
 * Pourquoi il échappe à {@link SYSTEM_CHANNEL_POLICY} alors qu'il porte la même marque :
 * ce plancher-là protège la **lecture** de l'état interne du pod — s'abonner à
 * `nodefony:syslog` fait sortir les journaux du serveur. Le canal montant ne rend rien ;
 * il ACCEPTE. Lui demander `ROLE_ADMIN` ne le rendrait pas plus sûr, cela le rendrait
 * inutile : on ne recueillerait que les erreurs survenues chez les administrateurs, quand
 * tout l'intérêt est de voir celles que subissent les utilisateurs.
 *
 * Les dangers propres à une surface d'écriture — noyer le journal, y fabriquer des
 * pistes — se traitent là où ils se posent : origine forcée par le serveur, débit et
 * taille bornés par connexion, sévérité plafonnée (`createSyslogUplinkHandler`).
 *
 * Le plancher irréductible reste respecté, et non contourné : `authenticated` est exigé,
 * donc une connexion ANONYME ne pousse rien. Limite assumée, à connaître avant de
 * chercher un journal qui n'existe pas : **les erreurs d'un visiteur non connecté ne
 * remontent pas** — celles de la page de connexion, notamment.
 */
export const UPLINK_CHANNEL_POLICY: IChannelPolicy = {
  authenticated: true,
};

/**
 * F2 (revue 0.6) — PLANCHER IRRÉDUCTIBLE du namespace réservé plateforme. Il
 * couvre tout ce qui expose l'état interne du pod (logs, audit, métriques,
 * requêtes, supervision) : une règle de config `realtimeChannels` (placée AVANT
 * les défauts, 1ᵉʳ match gagne) pourrait sinon l'OUVRIR à l'anonyme
 * (`{ authenticated:false }` ou policy vide). Le plancher garantit qu'un canal de
 * ce namespace exige TOUJOURS au moins `authenticated` — la config peut RESSERRER
 * (rôle/scope) ou re-cibler le rôle, jamais DESCENDRE sous authenticated. Le canal
 * d'audit en fait partie (son défaut ROLE_NODEFONY_ADMIN est déjà au-dessus, mais
 * le plancher le blinde contre une surcharge de config). Défense structurelle,
 * fail-closed (cf F1 fail-loud).
 */
export const RESERVED_FLOOR_PREFIXES = DEFAULT_SYSTEM_PREFIXES;

/**
 * Règles système par défaut. Le canal d'audit est placé EN TÊTE (1ᵉʳ match gagne)
 * avec son plancher super-admin propre ; le reste du namespace plateforme hérite de
 * {@link SYSTEM_CHANNEL_POLICY}. Le firewall y préfixe les règles issues de la
 * config (qui gagnent par ordre).
 */
export const DEFAULT_SYSTEM_RULES: readonly ISystemChannelRule[] =
  buildSystemRules(RESERVED_FLOOR_PREFIXES);

/**
 * Construit les règles système à partir d'une liste de namespaces réservés.
 *
 * Sépare la LISTE (quels namespaces sont réservés — propriété du hub realtime,
 * qui sert ces canaux) de la POLITIQUE (quels droits — propriété de la sécurité).
 * Le firewall appelle donc cette fabrique avec la liste que le hub lui donne, et
 * ne redéclare rien : un namespace ajouté côté realtime hérite automatiquement
 * d'une politique, au lieu de rester ouvert sans que personne ne le remarque.
 *
 * Le canal d'audit est placé EN TÊTE (premier match gagnant) : son plancher est
 * plus haut que celui du reste de l'observabilité. Il n'est pas un namespace mais
 * un canal précis — sa règle n'est donc posée que si la liste reçue le COUVRE : si
 * le hub cessait un jour de réserver ce territoire, la sécurité cesserait avec lui
 * de prétendre l'arbitrer, au lieu de garder une règle orpheline.
 *
 * @param prefixes - namespaces réservés (ordre indifférent).
 * @returns les règles, canal d'audit d'abord.
 */
export function buildSystemRules(
  prefixes: readonly string[],
): readonly ISystemChannelRule[] {
  const rules: ISystemChannelRule[] = [];
  const audit = PLATFORM_CHANNELS.audit;
  if (prefixes.some((prefix) => startsWithCI(audit, prefix))) {
    rules.push({ prefix: audit, policy: SECURITY_CHANNEL_POLICY });
  }
  // Canal MONTANT des journaux du navigateur — même exigence que l'audit d'être
  // nommé AVANT le namespace générique (premier match gagne), pour une raison
  // inverse : sa politique est plus BASSE, pas plus haute. Cf {@link UPLINK_CHANNEL_POLICY}.
  const uplink = PLATFORM_INBOUND.syslogUplink;
  if (prefixes.some((prefix) => startsWithCI(uplink, prefix))) {
    rules.push({ prefix: uplink, policy: UPLINK_CHANNEL_POLICY });
  }
  for (const prefix of prefixes) {
    rules.push({ prefix, policy: SYSTEM_CHANNEL_POLICY });
  }
  return rules;
}

/**
 * `word` (en minuscules) figure-t-il à la position `at` de `s`, insensible à la casse, sans allocation ?
 */
function wordAtCI(s: string, at: number, word: string): boolean {
  if (at + word.length > s.length) return false;
  for (let j = 0; j < word.length; j++) {
    let c = s.charCodeAt(at + j);
    if (c >= 65 && c <= 90) c += 32;
    if (c !== word.charCodeAt(j)) return false;
  }
  return true;
}

/**
 * Convention transverse `:health` ou `:stats` portée par le nom, insensible à la casse et sans allocation — le suffixe trouvé (en minuscules), ou `null`. Après le namespace de module (`mymod:health`), éventuellement suffixée d'une cadence (`nodefony:orm:health:5000`).
 *
 * Exécuté à CHAQUE trame jugée — une action RPC n'est jamais retenue. Les deux
 * motifs commencent par `:`, qui n'a pas de casse : on saute de `:` en `:` par
 * `indexOf` (natif) et on ne compare les deux mots qu'à ces positions, en une
 * passe. Le balayage naïf (chaque position, deux passes, casse abaissée à
 * chaque caractère) pesait plus que tout le reste du verrou sur un canal libre
 * (micro-frame-authorizer, verrou seul : 125 → 55 ns). Même verdict, prouvé
 * contre le balayage naïf par `realtimeFrameLock.test.ts`. Les retours sont des
 * littéraux : rien n'est alloué, et le refus expliqué
 * ({@link explainReservedSuffix}) nomme le suffixe par la MÊME fonction.
 */
function reservedConventionAt(s: string): ":health" | ":stats" | null {
  let i = s.indexOf(":");
  while (i !== -1) {
    if (wordAtCI(s, i + 1, "health")) return ":health";
    if (wordAtCI(s, i + 1, "stats")) return ":stats";
    i = s.indexOf(":", i + 1);
  }
  return null;
}

/**
 * Première règle système dont le préfixe couvre le canal, ou `null`. Premier
 * préfixe qui matche gagne (la config est placée AVANT les défauts par le
 * firewall → elle peut surcharger). Match INSENSIBLE À LA CASSE (cf
 * {@link startsWithCI}) : le plancher ne se contourne pas en altérant la casse
 * du namespace.
 */
function matchSystemRule(
  channel: string,
  rules: readonly ISystemChannelRule[],
): ISystemChannelRule | null {
  for (const rule of rules) {
    if (startsWithCI(channel, rule.prefix)) return rule;
  }
  return null;
}

/**
 * Politique système applicable à un canal, ou `null` si le canal n'est pas
 * réservé. Une règle de préfixe ({@link matchSystemRule}) passe avant tout ; à
 * défaut, les conventions transverses `:health`/`:stats` retombent sur la
 * politique système par défaut.
 */
function matchSystemPolicy(
  channel: string,
  rules: readonly ISystemChannelRule[],
): IChannelPolicy | null {
  const rule = matchSystemRule(channel, rules);
  if (rule !== null) return floorReserved(channel, rule.policy);
  return reservedConventionAt(channel) !== null ? SYSTEM_CHANNEL_POLICY : null;
}

/**
 * Explique un refus dû à la convention transverse `:health` / `:stats` — la phrase qui nomme le suffixe réservé, le rôle exigé et la surcharge, ou `null` si le refus a une autre cause.
 *
 * Le cas mérite sa phrase parce qu'il SURPREND : le hub ne réserve que l'espace
 * `nodefony:`, et une application qui nomme son canal `net:health` se le voit
 * refuser sans avoir rien déclaré — elle finissait par le renommer à l'aveugle.
 * Les autres refus (namespace de plateforme, politique déclarée) gardent le
 * détail générique du hub : la règle y est écrite par l'application ou nommée
 * par l'espace lui-même.
 *
 * Chemin FROID : appelé seulement après un refus. Ce n'est pas un oracle de
 * plus — la convention est un défaut public du framework, pas une politique de
 * l'application —, et le hub ne la laisse de toute façon partir au client
 * qu'hors production (`deniedDetail`).
 *
 * @param channel - canal refusé.
 * @param token - jeton de la connexion.
 * @param firewall - checker de rôle (hiérarchie comprise).
 * @param rules - règles système effectives (config puis défauts).
 * @returns la phrase, ou `null`.
 */
function explainReservedSuffix(
  channel: string,
  token: IRealtimeToken,
  firewall: IFrameAuthorizerFirewall,
  rules: readonly ISystemChannelRule[],
): string | null {
  // Une règle de préfixe a jugé : la convention n'y est pour rien.
  if (matchSystemRule(channel, rules) !== null) return null;
  const suffix = reservedConventionAt(channel);
  if (suffix === null) return null;
  if (satisfies(SYSTEM_CHANNEL_POLICY, token, firewall)) return null;
  const colon = channel.indexOf(":");
  const prefix = colon > 0 ? channel.slice(0, colon + 1) : channel;
  const roles = SYSTEM_CHANNEL_POLICY.roles ?? [];
  return (
    `« ${channel} » porte le suffixe « ${suffix} », que les politiques par ` +
    `défaut de la sécurité réservent à la plateforme dans TOUT espace de noms ` +
    `(${roles.join(" ou ")} exigé). Pour l'ouvrir à l'application, déclare une ` +
    `règle de préfixe dans \`realtimeChannels\` de la configuration de sécurité — ` +
    `par exemple \`{ pattern: "${prefix}", authenticated: true }\` : placée avant ` +
    `les défauts, elle gagne`
  );
}

/**
 * Canal visé par une trame — celui d'un `subscribe`, ou le nom d'un canal
 * entrant — ; `null` pour un `api.request` ou une trame sans nom lisible.
 */
function frameChannel(frame: unknown): string | null {
  if (typeof frame !== "object" || frame === null || !("method" in frame)) {
    return null;
  }
  const method = frame.method;
  if (method === "subscribe") {
    const params = "params" in frame ? frame.params : undefined;
    const channel =
      typeof params === "object" && params !== null && "channel" in params
        ? params.channel
        : undefined;
    return typeof channel === "string" ? channel : null;
  }
  return typeof method === "string" && method !== "api.request" ? method : null;
}

/**
 * F2 (revue 0.6) — applique le PLANCHER irréductible : si `channel` est dans un
 * namespace réservé plateforme ({@link RESERVED_FLOOR_PREFIXES}), l'autorisation
 * effective exige AU MOINS `authenticated`, même si la `policy` (issue d'une règle
 * de config) tente de l'ouvrir. Basé sur le namespace du CANAL, PAS sur le prefixe
 * de la règle qui a matché → pas de contournement via un prefixe de config plus
 * court/altéré (`{ prefix:"sec", authenticated:false }` sur `nodefony:audit`).
 * `policy.authenticated` déjà vrai (cas nominal, défauts + `:health`) → retour tel
 * quel, 0 allocation. N'alloue que sur une config qui tente de DESSERRER un
 * namespace réservé (cold path de misconfiguration).
 */
function floorReserved(
  channel: string,
  policy: IChannelPolicy,
): IChannelPolicy {
  if (policy.authenticated) return policy;
  for (const prefix of RESERVED_FLOOR_PREFIXES) {
    if (startsWithCI(channel, prefix)) {
      return { ...policy, authenticated: true };
    }
  }
  return policy;
}

/**
 * Le token satisfait-il la politique ? Contraintes cumulatives (ET) ; un champ
 * absent = pas de contrainte sur cet axe. SYNC, 0 lecture base (lit le token déjà
 * résolu au handshake).
 *  - `authenticated` : token non anonyme.
 *  - `roles` : l'un des rôles requis, hiérarchie comprise (un anonyme `[]` échoue).
 *  - `scopes` : l'un des scopes requis (session BFF n'en porte pas → refus).
 */
function satisfies(
  policy: IChannelPolicy,
  token: IRealtimeToken,
  firewall: IFrameAuthorizerFirewall,
): boolean {
  if (policy.authenticated && !token.isAuthenticated()) return false;
  if (policy.roles && policy.roles.length > 0) {
    const userRoles = token.getRoles();
    let granted = false;
    for (const role of policy.roles) {
      if (firewall.hasRole(userRoles, role)) {
        granted = true;
        break;
      }
    }
    if (!granted) return false;
  }
  if (policy.scopes && policy.scopes.length > 0) {
    const userScopes = token.getScopes();
    let granted = false;
    for (const scope of policy.scopes) {
      if (userScopes.includes(scope)) {
        granted = true;
        break;
      }
    }
    if (!granted) return false;
  }
  return true;
}

/**
 * Verrou `api.request {path}` — vérifie l'autorisation de ZONE du pathname (le
 * MÊME re-match de zone qu'un `GET {path}` ; ne regarde PAS la méthode logique).
 * Une zone protégée + un token anonyme = refus. Les mutations (POST/PUT/PATCH/
 * DELETE) restent possibles via le pont MAIS seulement si la route déclare le
 * transport WEBSOCKET + `methodOverride` (une route REST HTTP-only = 405,
 * inatteignable), et sont gardées EN PLUS par `@IsGranted` + clé d'idempotence au
 * data plane. Le verrou n'accorde donc que le plancher de ZONE, pas l'action.
 */
function authorizeApiRequest(
  firewall: IFrameAuthorizerFirewall,
  params: unknown,
  token: IRealtimeToken,
  onDeny?: FrameDenyReporter,
): boolean {
  const path =
    typeof params === "object" && params !== null && "path" in params
      ? params.path
      : undefined;
  // params invalides → laisser passer : le handler `api.request` renverra -32602
  // (on ne duplique pas sa validation ; le verrou ne décide QUE l'autorisation).
  if (typeof path !== "string") return true;
  const qi = path.indexOf("?");
  const pathname = qi === -1 ? path : path.slice(0, qi);
  // Source UNIQUE de zone, partagée avec `isSecure` HTTP (matchPath). Le host
  // n'est pas porté par la frame → match host-agnostique (la seule zone realtime
  // data plane n'a pas de vhost ; réserve J3b pour une zone realtime host-scopée).
  const area = firewall.matchPath(pathname);
  if (area && area.security && !token.isAuthenticated()) {
    // Refus audité (cold-path) : `pathname` déjà calculé → 0 surcoût.
    onDeny?.("api.request", pathname, "zone_protected", token);
    return false;
  }
  return true;
}

/**
 * Verrou `subscribe {channel}`, canaux entrants et actions — applique la
 * politique du nom. PLANCHER système prioritaire (namespace réservé) ; sinon
 * politique métier déclarée ; sinon canal libre.
 *
 * Deux sortes (ADR-0022 §6, décision 1 quater) : `subscribe` exige la LECTURE ;
 * une trame entrante (`writing`) exige la lecture ET l'écriture distincte quand
 * le nom en déclare une. L'écriture n'est jamais moins stricte que la lecture.
 */
function authorizeChannel(
  channel: string,
  writing: boolean,
  token: IRealtimeToken,
  firewall: IFrameAuthorizerFirewall,
  resolver: IChannelPolicyResolver | null,
  systemRules: readonly ISystemChannelRule[],
  onDeny?: FrameDenyReporter,
): boolean {
  // 1. Système = plancher non contournable (le métier ne peut pas l'affaiblir),
  //    et seul juge dans son namespace.
  let read = matchSystemPolicy(channel, systemRules);
  let write: IChannelPolicy | null = null;
  // 2. Métier (décorateur) seulement hors namespace système. UNE résolution
  //    rend les deux sortes ; un hub d'avant n'expose que la lecture.
  if (read === null && resolver !== null) {
    if (resolver.resolveChannelPolicies !== undefined) {
      const declared = resolver.resolveChannelPolicies(channel);
      if (declared === null) return true; // canal applicatif libre (public)
      read = declared.policy;
      if (writing) write = declared.write; // null : la lecture suffit
    } else {
      read = resolver.resolveChannelPolicy?.(channel) ?? null;
    }
  }
  if (read === null) return true; // canal applicatif libre (public)
  if (!satisfies(read, token, firewall)) {
    onDeny?.("channel", channel, "channel_policy", token); // refus audité (cold)
    return false;
  }
  if (write !== null && !satisfies(write, token, firewall)) {
    onDeny?.("channel", channel, "channel_write_policy", token);
    return false;
  }
  return true;
}

/** La politique tranche-t-elle elle-même le RÔLE (clause `roles` non vide) ? */
/**
 * Le nom tranche-t-il LUI-MÊME le rôle — namespace système (seul juge), ou
 * politique de lecture ou d'écriture qui porte une clause `roles` non vide ?
 * Alors les rôles de la zone d'entrée ne s'y ajoutent pas, comme `@IsGranted`
 * sur une route HTTP (`hasRoleClause`). Chemin froid : lu pour un jeton qui
 * n'a pas les rôles de la zone, jamais pour celui qui les a.
 */
function nameDecidesRole(
  channel: string,
  writing: boolean,
  resolver: IChannelPolicyResolver | null,
  systemRules: readonly ISystemChannelRule[],
): boolean {
  if (matchSystemPolicy(channel, systemRules) !== null) return true;
  if (resolver === null) return false;
  if (resolver.resolveChannelPolicies !== undefined) {
    const declared = resolver.resolveChannelPolicies(channel);
    return (
      declared !== null &&
      (decidesRole(declared.policy) || (writing && decidesRole(declared.write)))
    );
  }
  return decidesRole(resolver.resolveChannelPolicy?.(channel) ?? null);
}

function decidesRole(policy: IChannelPolicy | null): boolean {
  return (policy?.roles?.length ?? 0) > 0;
}

/**
 * Construit le verrou de frame WS branché sur le hub realtime par le firewall au
 * boot (`RealtimeService.setFrameAuthorizer`). SYNC, 0 lecture base : lit le
 * token déjà résolu au handshake et matche la cible de la frame contre la zone
 * (api.request) ou la politique du canal (subscribe/inbound).
 *
 * Trois surfaces gardées :
 *  - `api.request {path}` (pont socket) : re-match de zone HTTP → zone
 *    protégée + anonyme = refus (autorisation de ZONE, identique à `GET {path}` ;
 *    la méthode/action est gardée en aval par le router + `@IsGranted`).
 *  - `subscribe {channel}` : politique de canal (système plancher + déclaration
 *    métier `@RealtimeChannel` → rôles/scopes).
 *  - inbound (`method` = canal full-duplex déclaré avec policy) : même politique
 *    que `subscribe` — un client ne pousse pas sur un canal protégé sans droit.
 *
 * Toute autre frame (`ping`, `unsubscribe`, action explicitement ouverte) passe — le verrou
 * cible les surfaces qui atteignent le data plane / l'observabilité / un canal
 * protégé.
 *
 * @param firewall    - matcher de zone + checker de rôle (le `Firewall`).
 * @param options     - `channelResolver` (politiques métier déclarées, via le
 *                      service realtime) + `systemRules` (défauts + config) +
 *                      `onDeny` (rapporteur d'audit, invoqué sur refus seulement).
 * @returns un {@link FrameAuthorizer} sync (`true` = frame autorisée).
 */
export function buildFrameAuthorizer(
  firewall: IFrameAuthorizerFirewall,
  options?: {
    readonly channelResolver?: IChannelPolicyResolver | null;
    readonly systemRules?: readonly ISystemChannelRule[];
    readonly onDeny?: FrameDenyReporter;
  },
): FrameAuthorizer {
  const resolver = options?.channelResolver ?? null;
  const systemRules = options?.systemRules ?? DEFAULT_SYSTEM_RULES;
  const onDeny = options?.onDeny;
  // Verdicts FAVORABLES des rôles de zone, par jeton. Le jeton est figé à la
  // poignée de main et la zone d'entrée ne change pas pendant la connexion :
  // le verdict ne bouge pas, donc il se calcule UNE fois. Sans ce mémo, chaque
  // trame paierait `getRoles()` (une copie du tableau) et le parcours de la
  // hiérarchie. Clé faible : l'entrée part avec le jeton. Un refus n'est pas
  // retenu (rare, et l'anonyme partagé ne doit rien retenir). Alloué au premier
  // accord seulement.
  let zoneGranted: WeakMap<IRealtimeToken, ISecurityZone> | null = null;
  const holdsZoneRoles = (
    token: IRealtimeToken,
    zone: ISecurityZone,
  ): boolean => {
    if (zoneGranted?.get(token) === zone) return true;
    const roles = zone.roles;
    if (roles === null || !token.isAuthenticated()) return false;
    const held = token.getRoles();
    for (const role of roles) {
      if (firewall.hasRole(held, role)) {
        (zoneGranted ??= new WeakMap<IRealtimeToken, ISecurityZone>()).set(
          token,
          zone,
        );
        return true;
      }
    }
    return false;
  };
  // Dernière marche, seulement quand le hub remet une zone (connexion entrée
  // par une zone à rôles) et que la règle du nom a déjà accordé.
  const zoneAllows = (
    channel: string,
    writing: boolean,
    token: IRealtimeToken,
    zone: ISecurityZone,
  ): boolean => {
    // Le cas courant d'abord : le jeton a les rôles (mémo, une lecture).
    if (holdsZoneRoles(token, zone)) return true;
    // Chemin du refus, froid : le nom tranche-t-il LUI-MÊME le rôle ?
    if (nameDecidesRole(channel, writing, resolver, systemRules)) return true;
    onDeny?.("channel", channel, "zone_roles", token);
    return false;
  };
  const authorizer = (
    frame: unknown,
    token: IRealtimeToken,
    zone?: ISecurityZone | null,
  ): boolean => {
    // La trame arrive du réseau : on la RÉTRÉCIT, on ne la convertit pas. Une
    // trame sans `method` n'est soumise à aucune règle (le pair la rejette).
    if (typeof frame !== "object" || frame === null || !("method" in frame)) {
      return true;
    }
    const method = frame.method;
    if (method === "api.request") {
      const params = "params" in frame ? frame.params : undefined;
      return authorizeApiRequest(firewall, params, token, onDeny);
    }
    if (method === "subscribe") {
      const params = "params" in frame ? frame.params : undefined;
      const channel =
        typeof params === "object" && params !== null && "channel" in params
          ? params.channel
          : undefined;
      // params invalides → laisser passer : `startChannel` ignore un canal absent.
      if (typeof channel !== "string") return true;
      // La zone vient APRÈS la règle du nom, et seulement si le hub en remet
      // une : sans zone, le verrou est exactement celui d'avant, plus un test.
      return (
        authorizeChannel(
          channel,
          false,
          token,
          firewall,
          resolver,
          systemRules,
          onDeny,
        ) &&
        (zone === undefined ||
          zone === null ||
          zoneAllows(channel, false, token, zone))
      );
    }
    // Entrée full-duplex ou action : `method` = le nom. Jugé par sa politique
    // (système OU déclarée) s'il en a une, puis par les rôles de la zone
    // d'entrée s'il ne tranche pas le rôle et que le hub en remet une (jamais
    // pour le protocole). Sans politique ni zone : un `resolveChannelPolicies`
    // O(1) `null` et une comparaison.
    if (typeof method === "string") {
      // La zone vient APRÈS la règle du nom, et seulement si le hub en remet
      // une : sans zone, le verrou est exactement celui d'avant, plus un test.
      return (
        authorizeChannel(
          method,
          true,
          token,
          firewall,
          resolver,
          systemRules,
          onDeny,
        ) &&
        (zone === undefined ||
          zone === null ||
          zoneAllows(method, true, token, zone))
      );
    }
    return true;
  };
  // Lu par le hub APRÈS un refus seulement (chemin froid) : la trame acceptée
  // n'en paie rien.
  const explain = (frame: unknown, token: IRealtimeToken): string | null => {
    const channel = frameChannel(frame);
    return channel === null
      ? null
      : explainReservedSuffix(channel, token, firewall, systemRules);
  };
  // Qui tranche le rôle d'un nom — la MÊME règle que `zoneAllows` applique,
  // rendue pour l'introspection (`nodefony inspect realtime`), jamais lue par
  // une trame.
  const roleDecidedBy = (
    name: string,
    writing: boolean,
  ): "system" | "name" | "zone" =>
    matchSystemPolicy(name, systemRules) !== null
      ? "system"
      : nameDecidesRole(name, writing, resolver, systemRules)
        ? "name"
        : "zone";
  // Le hub refuse un verrou qui ne juge pas l'écriture face à une écriture
  // distincte déclarée : celui-ci la juge. Posé une fois, à la construction.
  return Object.assign(authorizer, {
    judgesWrite: true as const,
    explain,
    roleDecidedBy,
  });
}

export default buildFrameAuthorizer;
