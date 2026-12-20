import type { ContextType } from "../service/http-kernel";

/**
 * Ce que le pipeline HTTP/WS — et le résolveur de framework — lit de la zone de sécurité posée sur
 * `context.security` — et rien de plus.
 *
 * Le pare-feu vit dans `@nodefony/security`, qui dépend de `@nodefony/http` :
 * `http` ne peut donc pas nommer ses classes sans recréer un cycle. C'est le
 * LECTEUR qui définit le contrat ; `ISecuredArea` (security) l'étend, et le
 * typecheck de `security` garantit l'alignement.
 */
export interface ISecurityZone {
  /** Nom de la zone (journalisation, profiler). */
  readonly name: string;
  /** `true` si la zone exige une authentification. */
  readonly security: boolean;
  /** Zone sans session : aucune session n'est ouverte ni lue. */
  readonly stateless: boolean;
  /** Stratégie des authenticators : le premier qui répond, ou tous. */
  readonly mode: "first" | "all";
  /** Noms des authenticators candidats, dans l'ordre. */
  readonly authenticators: readonly string[];
  /**
   * Rôles exigés par la zone, en OU (un seul suffit) ; `null` = aucune exigence
   * de rôle. Lu par le résolveur de `@nodefony/framework` pour l'autorisation.
   */
  readonly roles: readonly string[] | null;
}

/**
 * Ce que le noyau HTTP appelle du pare-feu, service `firewall` du conteneur.
 *
 * Implémenté par `Firewall` (`@nodefony/security`), dont `IFirewall` étend ce
 * contrat de ses propres membres (CSP, authenticators, description).
 */
export interface IFirewallGate {
  /** Match rapide de zone : pose `context.security`, `true` si une zone capture. */
  isSecure(context: ContextType): boolean;
  /**
   * La zone d'un CHEMIN, calculée au démarrage — sans requête, donc sans hôte.
   *
   * `null` : aucune zone ne capture ce chemin. `undefined` : la réponse
   * dépend de l'hôte (une zone à hôte propre couvre le chemin avant toute
   * autre) ou la configuration du pare-feu est invalide — non calculable.
   * Lu par `@nodefony/realtime` pour savoir quels contrôleurs temps réel
   * partagent une socket (ADR-0022 §11).
   *
   * @param pathname - chemin de route, sans paramètre.
   */
  zoneOfPath?(pathname: string): ISecurityZone | null | undefined;
  /** Authentifie la requête d'une zone protégée ; rejette si elle est refusée. */
  handleSecurity(context: ContextType): Promise<ContextType>;
  /** Refuse une requête qui ne présente pas le jeton CSRF attendu. */
  enforceCsrf(context: ContextType): void;
  /** Répond au preflight CORS ; `204` quand la réponse est déjà envoyée. */
  handleCors(context: ContextType): number | undefined;
  /**
   * Pose les en-têtes de sécurité applicatifs (CSP, Permissions-Policy…) de la
   * réponse, appelé par la réponse juste avant son `writeHead`.
   *
   * @param contentType - `Content-Type` de la réponse, qui choisit la politique ;
   *   `null` = réponse sans contenu ; omis = type inconnu (politique complète).
   * @param servedAsFile - corps servi tel quel (fichier statique, relais) : aucun
   *   gabarit ne l'a écrit, il ne peut pas porter de nonce.
   */
  applySecurityHeaders(
    context: ContextType,
    contentType?: string | null,
    servedAsFile?: boolean,
  ): void;
  /**
   * Le revalidateur de l'identité authentifiée de la requête courante, pour une
   * connexion longue qui la gardera (flux SSE) : la même règle que les sockets
   * WebSocket. `null` pour un anonyme — rien à révoquer.
   */
  currentRevalidator?(): ((nowMs?: number) => Promise<boolean>) | null;
  /**
   * Prévenu quand le noyau HTTP a recalculé ses en-têtes de transport (édition à
   * chaud de `securityHeaders`) : la politique de contenu suit `frameOptions`,
   * qui pilote aussi `frame-ancestors`.
   */
  onTransportHeadersChanged?(): void;
  /**
   * Déclare les sources qu'un module ajoute à la politique de contenu
   * (`{ "connect-src": ["wss://rt.example.com"] }`). Un second appel du même
   * module REMPLACE sa contribution. Absent quand aucun pare-feu ne pose de CSP.
   *
   * @param moduleName - module qui contribue, clé de sa contribution
   * @param fragment - sources par directive, origines exactes (sans joker)
   */
  registerCspOrigins?(
    moduleName: string,
    fragment: Readonly<Record<string, readonly string[]>>,
  ): void;
  /** Retire la contribution CSP de `moduleName`. */
  unregisterCspOrigins?(moduleName: string): void;
  /**
   * Origines autorisées à LIRE la sonde de mise en service (`GET` sur
   * `health.readinessPath`), calculées une fois au démarrage du pare-feu.
   *
   * Lue par le noyau HTTP à `onReady` : la sonde est servie avant le pipeline,
   * le pare-feu n'y passe jamais. `null` : sonde fermée (le défaut). La chaîne
   * `"null"` n'y figure que si l'application l'a demandée pour la sonde seule.
   */
  readinessCorsOrigins?(): readonly string[] | null;
}
