import { ADMIN_DEFAULT_ROLE } from "./adminRbac";
import type { IMcpCaller } from "../../types/IMcpTool";

/**
 * Qui appelle le plan d'administration, tel qu'il se PRÉSENTE.
 *
 * Ce type existe pour une raison précise : les portes sans HTTP (commande
 * `inspect`, serveur MCP) fabriquaient un administrateur au lieu de porter une
 * identité. Le contrôle de rôle s'appliquait donc à un sujet inventé, et tout
 * porteur d'un jeton accepté obtenait la lecture d'administration complète.
 *
 * L'identité se PASSE, elle ne se déduit pas : chaque porte doit dire au nom de
 * qui elle appelle, et le compilateur l'y oblige.
 */
export interface IAdminCaller {
  /** L'utilisateur, quand la porte en connaît un. */
  user: unknown;
  /** Ses rôles RÉELS — c'est sur eux que le contrôle d'accès tranche. */
  roles: readonly string[];
  /**
   * Qui c'est, en clair. Sert au refus et au journal : « rôle X requis » sans
   * dire À QUI il manquait oblige à deviner quelle porte a été empruntée.
   */
  label: string;
  /**
   * `true` : l'opérateur du process, devant SA machine — le seul à qui la cause
   * d'une panne (le message d'une exception) se montre, puisqu'il possède déjà
   * les journaux. Absent ou `false` : appelant distant, à qui elle ne se publie
   * pas — elle peut porter un chemin, une chaîne de connexion, un secret.
   */
  local?: boolean;
}

/**
 * L'opérateur qui lance une commande sur sa propre application.
 *
 * Il possède déjà le processus : il lit les sources, il édite la configuration,
 * il peut arrêter le serveur. Lui refuser la lecture d'administration
 * n'ajouterait aucune barrière — il lui suffirait d'ouvrir un fichier — mais
 * rendrait la commande inutile. Le rôle est donc accordé ; ce qui compte, c'est
 * que ce soit ÉNONCÉ ici plutôt que fabriqué en silence au fond d'une lecture.
 *
 * @returns l'appelant à présenter depuis une commande locale.
 */
export function localOperatorCaller(): IAdminCaller {
  return {
    user: null,
    roles: [ADMIN_DEFAULT_ROLE],
    label: "opérateur local (CLI)",
    local: true,
  };
}

/**
 * Scope d'un jeton ouvrant la LECTURE du plan d'administration.
 *
 * La LECTURE tient en un seul scope : un scope par endpoint se périmerait à
 * chaque ajout. L'ÉCRITURE, elle, se donne domaine par domaine
 * ({@link ADMIN_WRITE_SCOPES}).
 */
export const ADMIN_SCOPE_READ = "admin:read";

/**
 * Scope d'un jeton pour agir AU NOM d'un autre compte (mesurer ses pages).
 *
 * ⚠️ Son nom promet davantage : il n'ouvre aucun outil qui modifie des données.
 * Lui donner ces pouvoirs aurait élargi en silence chaque clé déjà émise ; les
 * écritures portent donc leurs propres scopes ({@link ADMIN_WRITE_SCOPES}).
 */
export const ADMIN_SCOPE_WRITE = "admin:write";

/** Scope : activer, désactiver, verrouiller, déverrouiller un compte. */
export const ADMIN_SCOPE_USERS_WRITE = "admin:users:write";

/** Scope : déconnecter une session, ou toutes celles d'un compte. */
export const ADMIN_SCOPE_SESSIONS_WRITE = "admin:sessions:write";

/** Scope : révoquer une clé d'API. */
export const ADMIN_SCOPE_APIKEYS_WRITE = "admin:apikeys:write";

/** Scope : activer ou couper un webhook. */
export const ADMIN_SCOPE_WEBHOOKS_WRITE = "admin:webhooks:write";

/** Scope : changer, pour un temps borné, le niveau de journal d'un module. */
export const ADMIN_SCOPE_LOGS_WRITE = "admin:logs:write";

/**
 * Les scopes d'ÉCRITURE de l'administration, un par domaine.
 *
 * Trois propriétés, tenues par les fonctions de ce fichier et par la porte MCP :
 * seul un administrateur les obtient ({@link refusedAdminScopes}) ; aucun ne
 * donne de RÔLE ({@link rolesFromScopes}), donc aucun n'ouvre autre chose que son
 * domaine ({@link adminWriterFromMcp}) ; aucun n'est annoncé d'office à un
 * client, qui demanderait sinon tous les pouvoirs à la première connexion.
 *
 * La liste est FERMÉE : un scope `admin:…` propre à une application
 * (`admin:reports`) reste le sien.
 */
export const ADMIN_WRITE_SCOPES = [
  ADMIN_SCOPE_USERS_WRITE,
  ADMIN_SCOPE_SESSIONS_WRITE,
  ADMIN_SCOPE_APIKEYS_WRITE,
  ADMIN_SCOPE_WEBHOOKS_WRITE,
  ADMIN_SCOPE_LOGS_WRITE,
] as const;

/** Un des scopes d'écriture de l'administration. */
export type AdminWriteScope = (typeof ADMIN_WRITE_SCOPES)[number];

/**
 * Ce scope ouvre-t-il une écriture de l'administration ?
 *
 * @param scope - scope à reconnaître.
 * @returns `true` s'il figure dans {@link ADMIN_WRITE_SCOPES}.
 */
export function isAdminWriteScope(scope: string): scope is AdminWriteScope {
  return ADMIN_WRITE_SCOPES.some((known) => known === scope);
}

/**
 * Traduit les scopes d'un jeton en rôles Nodefony.
 *
 * Un scope d'écriture ({@link ADMIN_WRITE_SCOPES}) n'en donne AUCUN : le rôle
 * ouvrirait tout le plan, et la clé qui ne devait que couper un webhook lirait
 * les comptes.
 *
 * ⚠️ Les deux autres scopes mènent aujourd'hui au MÊME rôle, et ce n'est pas un
 * raccourci : le contrôle d'accès du plan d'administration est uniforme — tous
 * les endpoints exigent `ROLE_NODEFONY_ADMIN`, lectures comme mutations.
 * Distinguer ici produirait un théâtre d'autorisation : deux scopes séparés qui
 * ouvrent exactement la même chose, et une promesse que le code ne tient pas.
 * La séparation deviendra réelle quand `IAdminEndpoint.role` se différenciera.
 *
 * Un jeton qui ne porte aucun de ces scopes n'obtient **aucun rôle** : la
 * vérification d'audience (RFC 8707) prouve que le jeton vise cette ressource,
 * elle ne dit rien de ce que son porteur a le droit d'y faire.
 *
 * ## Rôle et scope — la doctrine, et l'asymétrie qui reste
 *
 * Autorisation effective = **droits de l'utilisateur ∧ portée déléguée au
 * porteur**. Un scope borne ce qu'un TIERS peut faire au nom de quelqu'un ; en
 * session directe (cookie, Studio) il n'y a pas de tiers, donc rien à borner et
 * le rôle suffit. Dès qu'un JETON entre en jeu, il y a délégation, et les deux
 * doivent mordre — c'est ce que fait cette fonction, avec
 * {@link refusedAdminScopes} qui borne l'autre bout : porter le rôle ne suffit
 * pas à obtenir le scope, porter le scope ne suffit pas à avoir le rôle.
 *
 * ⚠️ **Dette nommée, non fermée** : un jeton présenté sur la porte HTTP
 * (`ExternalJwtAuthenticator`, `subjectPolicy: "require"`) est rattaché à un
 * compte local et hérite des rôles de ce compte **sans** intersection avec ses
 * scopes — les routes du plan d'administration sont montées par le broker, donc
 * ne portent aucun `@RequireScope`. Le même porteur obtient donc plus par HTTP
 * que par MCP. Fermer cela suppose que la provenance de l'identité (session ou
 * jeton) voyage jusqu'au contrôle de rôle, ce qu'elle ne fait pas aujourd'hui.
 *
 * ⚠️ Et ce n'est pas du moindre privilège : le plan d'administration n'a qu'UN
 * rôle, qui ouvre tous ses endpoints. « Fail-closed » — pas de laissez-passer
 * par défaut — n'est pas « Zero Trust ». La granularité réelle suppose que
 * `IAdminEndpoint.role` se différencie ; tant qu'il ne l'est pas, découper les
 * scopes plus finement ne serait qu'un décor.
 *
 * @param scopes - scopes accordés par le serveur d'autorisation.
 * @returns les rôles à présenter, éventuellement aucun.
 */
export function rolesFromScopes(scopes: readonly string[]): string[] {
  return scopes.includes(ADMIN_SCOPE_READ) || scopes.includes(ADMIN_SCOPE_WRITE)
    ? [ADMIN_DEFAULT_ROLE]
    : [];
}

/**
 * Les scopes d'administration demandés que ce porteur **ne peut pas** obtenir.
 *
 * Réciproque de {@link rolesFromScopes}, et indispensable avec elle : si un
 * scope ouvre le plan d'administration, alors l'émetteur ne peut pas le signer
 * sur simple demande. Sans cette borne, « tout jeton vaut administrateur »
 * devient « tout jeton QUI DEMANDE vaut administrateur » — le trou change de
 * forme, pas de taille.
 *
 * Ne juge QUE les scopes d'administration du framework. Les scopes d'une
 * application (`shop:read`, `billing:export`) ne regardent pas Nodefony : c'est
 * à elle de dire qui peut les obtenir.
 *
 * @param requested - scopes demandés au grant (RFC 6749 §3.3).
 * @param roles - rôles du porteur, tels que son compte les porte.
 * @returns les scopes à REFUSER — vide si la demande est légitime.
 */
export function refusedAdminScopes(
  requested: readonly string[],
  roles: readonly string[],
): string[] {
  if (roles.includes(ADMIN_DEFAULT_ROLE)) return [];
  return requested.filter(
    (scope) =>
      scope === ADMIN_SCOPE_READ ||
      scope === ADMIN_SCOPE_WRITE ||
      isAdminWriteScope(scope),
  );
}

/**
 * Présente un appelant MCP au plan d'administration.
 *
 * Aucune décision ici : les rôles ont été posés par la porte, qui seule sait si
 * elle est protégée et par qui. Cette fonction ne fait que TRADUIRE — et c'est
 * volontaire : la traduction est le seul endroit où une identité pourrait se
 * perdre, alors elle ne fait rien d'autre que la transporter.
 *
 * Une seule traduction pour tous les appelants MCP : les outils du devkit (porte
 * `/nodefony/mcp`) et ceux d'un agent hébergé par l'application la partagent,
 * pour que la garde de rôle d'une lecture d'administration morde pareil des deux
 * côtés.
 *
 * @param caller - l'appelant établi par la porte.
 * @returns la même identité, dans le vocabulaire du plan d'administration.
 */
export function adminCallerFromMcp(caller: IMcpCaller): IAdminCaller {
  return {
    user: null,
    roles: caller.roles,
    label: caller.subject
      ? `le porteur « ${caller.subject} »`
      : caller.authenticated
        ? "un porteur authentifié"
        : "un appelant anonyme",
  };
}

/**
 * Présente un appelant MCP à UNE écriture du plan d'administration.
 *
 * Le rôle d'administrateur n'est prêté qu'à un porteur IDENTIFIÉ dont le jeton
 * porte ce scope précis ; tout autre se présente sans rôle, et le plan le refuse
 * (403). L'opérateur d'une porte non protégée n'y fait pas exception : personne
 * ne saurait dire, dans la trace, qui a agi.
 *
 * ⚠️ Le rôle prêté ouvrirait n'importe quel endpoint : à l'outil qui appelle de
 * n'en viser qu'un, et de composer lui-même le corps qu'il envoie — jamais de
 * transmettre les arguments de l'agent.
 *
 * @param caller - l'appelant établi par la porte.
 * @param scope - le scope qu'exige cette écriture.
 * @returns l'identité à présenter, avec ou sans rôle.
 */
export function adminWriterFromMcp(
  caller: IMcpCaller,
  scope: AdminWriteScope,
): IAdminCaller {
  const { subject } = caller;
  const named = subject !== undefined && subject !== "";
  return {
    // L'audit des endpoints nomme l'acteur par `identifier`.
    user: named ? { id: subject, identifier: subject } : null,
    roles:
      caller.authenticated && named && caller.scopes.includes(scope)
        ? [ADMIN_DEFAULT_ROLE]
        : [],
    label: adminCallerFromMcp(caller).label,
  };
}
