/**
 * Composition PURE de la configuration MCP d'un projet — `.mcp.json`.
 *
 * Séparée de l'écriture pour la même raison que `env`, `card` et `ai:sync` :
 * ce qui décide (que faut-il écrire ? est-ce déjà bon ?) s'éprouve sans toucher
 * au disque, donc se teste vraiment.
 *
 * ## Ce que ce fichier NE fait pas
 *
 * Il ne lance aucun serveur et n'en décrit aucun : le serveur MCP de Nodefony
 * est une **route** de l'application (`POST /nodefony/mcp`), servie par le
 * module `@nodefony/devkit`. Ce fichier ne produit que le **câblage** — le
 * papier qui dit à un agent où taper.
 */

import { stripTrailingSlashes } from "../Tools";

/** Nom de la clé sous laquelle notre serveur est déclaré. */
export const MCP_SERVER_KEY = "nodefony";

/** Fichier de configuration, à la racine du projet. */
export const MCP_CONFIG_FILE = ".mcp.json";

/**
 * Chemin de l'endpoint MCP.
 *
 * ## Pourquoi `/nodefony/mcp`, et pas `/nodefony/devkit/api/mcp`
 *
 * Cette URL est un **contrat public** : elle est écrite dans le `.mcp.json` de
 * chaque utilisateur. Y faire figurer le module qui l'implémente la rendrait
 * caduque au premier déménagement — or ce serveur a vocation à bouger le jour
 * où une application voudra s'exposer en production (le devkit, lui, est
 * `policy: "dev"`). Le nom d'un module est un détail d'implémentation ; une URL
 * ne l'est pas.
 *
 * Le segment `api` est écarté pour une autre raison : il désigne le plan
 * d'administration JSON de Studio, avec son contrôle d'accès par rôle. Le MCP
 * n'est ni REST ni destiné à Studio — ranger deux protocoles sous le même
 * segment promettrait une parenté qui n'existe pas.
 *
 * Et `/mcp` à la racine, qui est la convention de fait ailleurs, prendrait un
 * chemin qui **appartient à l'application** : `/nodefony` est le préfixe
 * réservé du framework, donc sans collision possible.
 *
 * Constante et **non configurable** : une route décorée est statique, et un
 * réglage qui n'agirait pas serait pire qu'aucun réglage.
 */
export const MCP_ENDPOINT_PATH = "/nodefony/mcp";

/**
 * Nom de la variable d'environnement qui porte le jeton de la porte MCP.
 *
 * 🔴 C'est la VARIABLE qui s'écrit dans `.mcp.json`, jamais le jeton : ce
 * fichier est un fichier de projet, suivi par git. Les clients MCP développent
 * `${VAR}` à la lecture, donc le porteur reste dans l'environnement du poste et
 * ne peut pas partir dans un commit.
 */
export const MCP_TOKEN_ENV = "NF_MCP_TOKEN";

/** Une entrée de serveur MCP en transport HTTP. */
export interface IMcpServerEntry {
  /** Transport — seul `http` est produit ici (cf `type` de la spec). */
  type: "http";
  /** URL absolue de l'endpoint. */
  url: string;
  /**
   * En-têtes ajoutés à chaque requête. Posés uniquement en mode authentifié —
   * la spécification MCP impose l'en-tête `Authorization` sur CHAQUE requête,
   * pas seulement à la première.
   */
  headers?: Partial<Record<string, string>>;
}

/**
 * Entrée relue d'un fichier existant : l'utilisateur ou un autre outil a pu
 * déclarer sous notre clé un autre transport que `http`.
 */
type TStoredMcpServerEntry = Omit<IMcpServerEntry, "type"> & { type: string };

/**
 * Un fichier de configuration MCP dans son entier — `.mcp.json` ou celui d'un
 * agent qui tient le sien.
 *
 * ⚠️ **Les deux racines sont optionnelles parce qu'un document n'en porte
 * jamais qu'UNE.** VS Code nomme la sienne `servers`, tous les autres
 * `mcpServers` ; écrire les deux poserait chez chacun une clé qu'il ignore, et
 * qui vieillirait sans que personne la relise. La racine à lire se demande à la
 * grammaire — {@link serveursDe}.
 */
export interface IMcpConfigDocument {
  /** Racine de `.mcp.json` et de Cursor. */
  mcpServers?: Record<string, IMcpServerEntry>;
  /** Racine de VS Code. */
  servers?: Record<string, IMcpServerEntry>;
  /** Tout ce que le projet y avait déjà mis est conservé tel quel. */
  [key: string]: unknown;
}

/**
 * Grammaire d'un fichier de configuration MCP.
 *
 * Injectée plutôt que déduite : c'est elle qui a valu l'existence du canal
 * `fichier-agent` — deux outils qui parlent le même protocole n'écrivent pas le
 * même fichier, et un document recopié de l'un à l'autre est accepté puis
 * ignoré.
 */
export interface IMcpGrammar {
  /** Clé racine qui porte les serveurs. */
  root: "servers" | "mcpServers";
  /** Comment ce format référence une variable d'environnement. */
  refVariable: (env: string) => string;
}

/**
 * La grammaire de `.mcp.json` — celle que Claude Code lit, et notre défaut.
 *
 * `${VAR}` nu : c'est la forme historique du format, et elle diffère du
 * `${env:VAR}` que VS Code et Cursor attendent.
 */
export const MCP_GRAMMAR: IMcpGrammar = {
  root: "mcpServers",
  refVariable: (env) => `\${${env}}`,
};

/**
 * Les serveurs déclarés dans un document, quelle que soit sa racine.
 *
 * Exposé pour qu'aucun appelant n'ait à deviner la clé : c'est le seul endroit
 * où l'on sait que `servers` et `mcpServers` désignent la même chose.
 *
 * @param document - le document lu, ou `null`
 * @param racine - la clé à lire (défaut : celle de `.mcp.json`)
 * @returns les serveurs, ou un objet vide — jamais `undefined`
 */
export function serversOf(
  document: IMcpConfigDocument | null,
  root: IMcpGrammar["root"] = MCP_GRAMMAR.root,
): Record<string, IMcpServerEntry> {
  return document?.[root] ?? {};
}

/** Ce que la commande a décidé de faire. */
export type McpConfigAction = "pose" | "remplace" | "inchange";

/** Résultat de la composition — ce qu'on écrira, et pourquoi. */
export interface IMcpConfigPlan {
  action: McpConfigAction;
  /** Document complet à écrire (identique à l'existant si `inchange`). */
  document: IMcpConfigDocument;
  /** URL retenue. */
  url: string;
  /** URL précédente, quand on remplace. */
  previousUrl?: string;
  /**
   * `true` quand l'entrée précédente portait un en-tête d'autorisation que
   * celle-ci n'a plus.
   *
   * 🔴 Sans cela, `nodefony ai:mcp` sans `--auth` RETIRAIT l'authentification
   * configurée la veille en annonçant « remplaçait <la même URL> » — un
   * remplacement qui ne remplace rien de visible, et une porte qui redevient
   * anonyme sans que personne l'ait demandé. Une configuration qu'on enlève se
   * NOMME.
   */
  authRemoved?: boolean;
  /** `true` si l'entrée écrite porte l'en-tête d'autorisation. */
  auth?: boolean;
}

/**
 * Compose l'URL de l'endpoint MCP.
 *
 * @param origin - origine du serveur (`http://localhost:5151`)
 * @param endpointPath - chemin de l'endpoint, tel que le module le monte
 */
export function buildMcpUrl(origin: string, endpointPath: string): string {
  // `stripTrailingSlashes` et non `/\/+$/` : le motif backtracke sur une suite
  // de barres obliques (ReDoS polynomial), et le helper du cœur n'alloue rien
  // quand il n'y a rien à couper. Une règle = une implémentation.
  return `${stripTrailingSlashes(origin)}${endpointPath}`;
}

/**
 * Décide ce qu'il faut écrire dans `.mcp.json`.
 *
 * ⭐ **Le document existant est PRÉSERVÉ**, et pas seulement par politesse :
 * un projet y déclare ses autres serveurs MCP, et une commande de câblage qui
 * les emporterait serait une commande qu'on n'ose plus lancer. Seule la clé
 * `nodefony` est posée ou mise à jour.
 *
 * L'idempotence est au sens FORT : une URL déjà correcte rend `inchange`, donc
 * l'appelant n'écrit pas — l'horodatage du fichier ne bouge pas, et l'arbre
 * reste propre.
 *
 * @param existing - document déjà présent, ou `null`
 * @param url - URL de l'endpoint à déclarer
 */
export function planMcpConfig(
  existing: IMcpConfigDocument | null,
  url: string,
  options: { auth?: boolean; grammar?: IMcpGrammar } = {},
): IMcpConfigPlan {
  // 🔴 UNE implémentation pour les trois formats. La décision — conserver
  // l'autorisation trouvée, préserver les autres serveurs, rendre `inchange`
  // quand rien ne bouge — est la MÊME partout ; seules la clé racine et la
  // façon de nommer une variable changent. Recopier cette fonction par
  // grammaire aurait fait diverger les règles, chacune passant ses tests.
  const grammar = options.grammar ?? MCP_GRAMMAR;
  const { root } = grammar;
  const servers: Record<string, IMcpServerEntry> = {
    ...serversOf(existing, root),
  };
  const base: IMcpConfigDocument = existing
    ? { ...existing, [root]: servers }
    : { [root]: servers };

  const previous: TStoredMcpServerEntry | undefined = Object.hasOwn(
    servers,
    MCP_SERVER_KEY,
  )
    ? servers[MCP_SERVER_KEY]
    : undefined;
  // 🔴 Le mode d'autorisation se CONSERVE par défaut.
  //
  // Il était réinitialisé : relancer `ai:mcp` pour rafraîchir une URL retirait
  // l'en-tête posé la veille, et la porte redevenait anonyme. Constaté deux
  // fois en une heure, dont une par la commande la plus anodine qui soit
  // (`--json`, qui ne prétend même pas modifier un réglage). Une commande de
  // déclaration ne DÉSARME pas ce qu'elle trouve : le retrait se demande
  // (`--no-auth`).
  const auth =
    options.auth === true
      ? true
      : options.auth === false
        ? false
        : Boolean(previous?.headers?.Authorization);
  const entry: IMcpServerEntry = auth
    ? {
        type: "http",
        url,
        headers: {
          Authorization: `Bearer ${grammar.refVariable(MCP_TOKEN_ENV)}`,
        },
      }
    : { type: "http", url };
  servers[MCP_SERVER_KEY] = entry;

  const authRemoved =
    Boolean(previous?.headers?.Authorization) && !entry.headers?.Authorization;
  if (!previous) {
    return { action: "pose", document: base, url, auth };
  }
  // Repasser en anonyme doit PRENDRE : laisser un en-tête derrière ferait
  // échouer la connexion sur un jeton expiré, sans que rien ne dise pourquoi.
  const memeAuth =
    (previous.headers?.Authorization ?? null) ===
    (entry.headers?.Authorization ?? null);
  if (previous.url === url && previous.type === "http" && memeAuth) {
    return { action: "inchange", document: base, url, auth };
  }
  return {
    action: "remplace",
    document: base,
    url,
    auth,
    previousUrl: previous.url,
    ...(authRemoved ? { authRemoved: true } : {}),
  };
}

/**
 * URL des métadonnées de la porte protégée (RFC 9728) : le chemin bien connu
 * s'INSÈRE entre l'hôte et le chemin de la ressource, il ne s'y ajoute pas.
 *
 * @param url - URL de l'endpoint MCP
 * @returns l'URL du document de métadonnées
 */
export function metadataUrlOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}/.well-known/oauth-protected-resource${u.pathname}`;
  } catch {
    return `/.well-known/oauth-protected-resource`;
  }
}

/**
 * Rend le plan pour un lecteur humain.
 *
 * Dit surtout **ce qui reste à faire** : écrire le fichier ne branche rien tant
 * que l'application ne tourne pas, et un agent déjà lancé ne relit pas sa
 * configuration. Taire ces deux conditions produirait le pire des retours — un
 * succès annoncé, suivi d'un outil introuvable.
 */
export function renderMcpPlan(
  plan: IMcpConfigPlan,
  file: string,
  dryRun: boolean,
): string {
  const verbe =
    plan.action === "pose"
      ? "posé"
      : plan.action === "remplace"
        ? "mis à jour"
        : "déjà à jour";
  const lines = [
    dryRun
      ? `${file} — ${plan.action} (simulation, rien n'est écrit)`
      : `${file} — ${verbe}`,
    `  serveur « ${MCP_SERVER_KEY} » → ${plan.url}`,
  ];
  if (plan.previousUrl && plan.previousUrl !== plan.url) {
    lines.push(`  (remplaçait ${plan.previousUrl})`);
  }
  if (plan.authRemoved) {
    // Le seul changement peut être l'en-tête : le taire ferait passer une
    // dé-authentification pour un rafraîchissement anodin.
    lines.push(
      `  ⚠ l'en-tête Authorization a été RETIRÉ — la porte est redevenue anonyme.`,
      `    (le remettre : nodefony ai:mcp --auth)`,
    );
  }
  lines.push(
    "",
    "Pour que ça réponde :",
    "  1. l'application doit TOURNER (npm run dev) — le serveur MCP est une de ses routes ;",
    "  2. redémarre ton agent, il ne relit pas sa configuration en cours de route.",
  );
  if (plan.auth === true) {
    // Où prendre un jeton : la porte le PUBLIE (RFC 9728). Nommer ici la route
    // d'un module produirait une phrase qui ment le jour où ce module la
    // déplace — et le cœur n'a pas à connaître les routes de `security`.
    const metadata = metadataUrlOf(plan.url);
    lines.push(
      "",
      `Mode AUTHENTIFIÉ — l'en-tête envoie \${${MCP_TOKEN_ENV}}, jamais un jeton écrit ici.`,
      `  1. la porte publie où prendre un jeton :  curl ${metadata}`,
      "     (champ `authorization_servers` — RFC 9728) ;",
      "  2. obtiens-en un, sans serveur ni mot de passe — l'application le SIGNE :",
      // ⚠️ Cette ligne a dit « écrit dans .env » alors que le jeton n'y va
      // plus : il va là où l'AGENT le lit, et nulle part ailleurs. Un texte
      // périmé envoie chercher un secret dans un fichier qui ne le porte pas —
      // c'est exactement le diagnostic d'une heure qui a mené à ce changement.
      `       nodefony security:mcp:token --write     ${"→ pose " + MCP_TOKEN_ENV + " chez tes agents"}`,
      "       nodefony security:mcp:token             (l'affiche, pour un export manuel)",
      "     Elle vise l'audience de la porte d'elle-même (RFC 8707) : un jeton",
      "     d'audience différente serait refusé, à juste titre ;",
      `  3. ou exporte-le à la main :             export ${MCP_TOKEN_ENV}=<access_token>`,
      "  4. un jeton d'accès EXPIRE — pose une durée qui tienne la journée :",
      "       nodefony security:mcp:token --write --ttl 10080   (7 jours)",
      "  5. pour un robot qui tourne sans personne, une clé d'API révocable seule :",
      "       nodefony security:mcp:key --write       (la porte doit écrire apiKeys: true)",
      "",
      "Sans jeton, la porte sert quand même ses outils publics — l'authentification",
      "ajoute les outils réservés, elle n'est pas un péage.",
    );
  }
  return `${lines.join("\n")}\n`;
}
