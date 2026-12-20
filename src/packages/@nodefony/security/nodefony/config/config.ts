import { z } from "zod";
import {
  DEFAULT_LOGIN_PAGE_SKIN,
  LOGIN_PAGE_LAYOUTS,
  LOGIN_PAGE_PATH,
  LOGIN_PAGE_SKINS,
  parseDiscoveryUrl,
  safeRedirectPath,
} from "nodefony";
import { parseKeySet } from "../src/token/JwtKeystore";
import { scopeGrantKeyProblem } from "../src/token/scopeGrants";
import {
  isPlatformRole,
  PLATFORM_ROLE_PREFIX,
} from "../src/oauth/providerRoles";

/**
 * ════════════════════════════════════════════════════════════════════════════
 *  @nodefony/security — CONFIGURATION DU MODULE (schéma Zod = source unique)
 *
 * ⭐ TL;DR : CE SCHÉMA EST LA CONFIG. Chaque `.default(...)` = la valeur d'usine ;
 * changer un défaut du module = ÉDITER ICI (et nulle part ailleurs). L'app, elle,
 * surcharge via `use("@nodefony/...", { … })` dans SON `nodefony.config.ts`.
 * ════════════════════════════════════════════════════════════════════════════
 *
 * RÈGLE D'OR (ADR-0006) : ce fichier porte le **schéma Zod commenté** (type +
 * validation + défaut + doc) ET matérialise les défauts via `parse({})`. Aucune
 * valeur n'est re-tapée ailleurs. Le builder (`defineModuleConfig.ts` →
 * `defineSecurityConfig` : parse + détection de conflits de zones + freeze)
 * importe le schéma D'ICI (nœud bas : ce fichier n'importe que `zod`).
 *
 * Principes (≠ copie Symfony) :
 * - **Groupé par préoccupation** : une section = un sujet sécu (firewall, cors,
 *   csrf, headers, rateLimit, jwt, apiKeys, webhooks, audit, studio).
 * - **Tout est désactivable** : chaque défense porte `enabled` → Studio l'allume/
 *   l'éteint à chaud (overlay runtime, sans redéploiement).
 * - **Auto-documenté + introspectable** : chaque champ porte `.describe()` →
 *   `securityConfigJsonSchema()` produit un JSON Schema dont Studio dérive un
 *   formulaire d'édition (zéro UI hardcodée).
 * - **Défauts SÛRS** : Zero Trust, CORS strict (jamais `*`+credentials), Studio OFF.
 *
 * OÙ SURCHARGER (précédence croissante — cf ADR-0006) :
 *   • App (typé)         : `use("@nodefony/security", { … })` dans `nodefony.config.ts` ;
 *   • Par environnement  : la fonction `(ctx) => …` de `nodefony.config.ts` (`ctx.isProd`…) ;
 *   • Déploiement/Docker : `NF__SECURITY__<CHEMIN>=valeur` (override env générique) ;
 *   • Studio (à chaud)   : chaque section porte `enabled` → activable/désactivable.
 */

const encoderSchema = z.strictObject({
  type: z
    .enum(["argon2id", "bcrypt"])
    .default("argon2id")
    .describe(
      "Algorithme de hash du mot de passe. Argon2id (RFC 9106) = défaut : memory-hard, résiste au parallélisme GPU/ASIC. bcrypt = legacy supporté (limite 72 octets).",
    ),
  // ── Argon2id — minimums OWASP (m=19 MiB, t=2, p=1) imposés par le schéma ──
  memoryKiB: z
    .number()
    .int()
    .min(19456)
    .default(19456)
    .describe(
      "Argon2id : mémoire par hash (KiB). 19456 = 19 MiB, minimum OWASP.",
    ),
  timeCost: z
    .number()
    .int()
    .min(2)
    .default(3)
    .describe(
      "Argon2id : passes d'itération. Défaut 3 (> minimum OWASP t=2 ; RFC 9106 « uniformly safe ») — renchérit l'attaquant sans augmenter la RAM par hash (anti-DoS). Bench cible 50-100 ms/hash.",
    ),
  parallelism: z
    .number()
    .int()
    .min(1)
    .default(1)
    .describe("Argon2id : lanes parallèles. Défaut 1 (OWASP)."),
  // ── bcrypt (legacy) ──
  rounds: z
    .number()
    .int()
    .min(10)
    .max(15)
    .default(12)
    .describe("bcrypt : coût (10–15). Ignoré par argon2id."),
});

const areaSchema = z
  .strictObject({
    pattern: z.string().describe("Pattern d'URL (RegExp) capturé par la zone."),
    security: z
      .boolean()
      .default(true)
      .describe("Zone protégée (Zero Trust). false = publique explicite."),
    stateless: z
      .boolean()
      .default(false)
      .describe(
        "Stratégie d'identité AU-DESSUS du protocole (HTTP reste stateless par nature). false (défaut) : la zone PEUT tenir un registre serveur — la session n'est créée qu'AU LOGIN (jamais pour un anonyme, zéro alloc), cookie opaque révocable (BFF). true : aucun registre — chaque requête porte sa preuve complète (JWT/clé API), la session est ignorée même si un cookie est présent. ⚠️ Une zone destinée à un appelant NON-NAVIGATEUR (service partenaire, script, agent) doit être `true` : laissée à `false`, elle marche à l'essai — un navigateur ou un `curl -c` renvoie le cookie posé — puis échoue chez le vrai client, qui ne stocke rien et repart anonyme à chaque requête. Le symptôme est un 401 intermittent en production, que rien dans le code ne montre.",
      ),
    mode: z
      .enum(["first", "all"])
      .default("first")
      .describe(
        "Chaîne d'authenticators : 'first' = le premier qui reconnaît la requête authentifie (ex. cookie OU bearer) ; 'all' = tous doivent passer (ex. mtls+jwt zone admin).",
      ),
    authenticators: z
      .array(z.string())
      .default([])
      .describe(
        "Authenticators de la zone (sémantique selon `mode`). Validés au boot contre le registre.",
      ),
    roles: z
      .array(z.string())
      .default([])
      .describe(
        "Rôle(s) exigés PAR DÉFAUT dans la zone, en OU (l'un suffit ; hiérarchie comprise). Vide (défaut) = la zone n'exige qu'une identité, et toute route qu'elle couvre est ouverte à n'importe quel compte authentifié — c'est un défaut OUVERT, qu'une surface d'administration ne doit pas garder. Renseigné, le rôle s'applique à toute route de la zone qui ne décide PAS elle-même de son autorisation : une route gardée (`@IsGranted`, `@RequireScope`) et le pont du plan d'administration (qui résout un rôle par point d'entrée) gardent la main — sans quoi une zone fermée à l'administrateur écraserait un point d'entrée voulu accessible à son propriétaire (`me`, `sessions/mine`). Un refus ici est un 403 (authentifié, pas autorisé), jamais un 401.",
      ),
    entryPoint: z
      .string()
      .refine((value) => safeRedirectPath(value, "") === value, {
        error:
          "entryPoint doit être un chemin de CETTE origine (`/login`), jamais une adresse externe",
      })
      .optional()
      .describe(
        "Page de connexion vers laquelle conduire un visiteur anonyme qui NAVIGUE (GET ou HEAD, `Accept: text/html`, `Sec-Fetch-Mode: navigate` s'il est présent) : 302 vers `<entryPoint>?from=<chemin demandé>`, et la page de connexion ramène au chemin demandé. Tout le reste — appel d'API, `fetch`, POST, WebSocket — garde son 401 et son `WWW-Authenticate`. Le refus reste journalisé (`auth.denied`). Absent (défaut) : 401 pour tous.",
      ),
    host: z
      .string()
      .optional()
      .describe(
        "Domaine/vhost de la zone (ex. admin.exemple.com). Omis = tous domaines.",
      ),
    resource: z
      .string()
      .optional()
      .describe(
        "URI canonique de la ressource protégée — l'AUDIENCE qu'un jeton doit porter pour être accepté ici (RFC 8707 §2). Obligatoire dès que la zone liste un authenticator de jetons TIERS (`external-jwt`), qui refuse de démarrer sans elle. C'est ce qui empêche un jeton valide, délivré au même porteur pour un AUTRE service, d'être rejoué sur celui-ci. Elle s'ÉCRIT et ne se dérive pas du `Host` : derrière un relais, ce que le processus croit être son adresse n'est pas ce que le client a demandé, et l'audience doit être exactement celle que le serveur d'autorisation a inscrite dans le jeton. L'application peut aussi ÉMETTRE des jetons pour cette ressource (`resource` à l'émission, RFC 8707) sans la recopier dans `jwt.audiences` : elle y est ajoutée après les audiences déclarées, qui gardent l'audience par défaut. Un CHEMIN (« /api/partner ») est rendu absolu contre `jwt.issuer`, l'adresse publique de l'application — la forme d'un module qui apporte sa zone sans connaître cette adresse ; le démarrage refuse si l'émetteur n'est pas une URL http(s). Ex. « https://api.example.com/mcp ».",
      ),
    realtime: z
      .boolean()
      .default(true)
      .describe(
        "Zone valable AUSSI pour les frames WebSocket (api.request + subscribe), pas seulement HTTP. Défaut `true` (Zero Trust : une zone protégée ferme TOUS ses transports — un opt-IN laisserait le WS anonyme par omission = fail-open). `false` = opt-out explicite pour une zone strictement HTTP. Le verrou WS consulte la MÊME zone que HTTP — invariant : `api.request {path}` n'accorde jamais plus que `GET {path}`.",
      ),
    subjectPolicy: z
      .enum(["require", "ephemeral"])
      .optional()
      .describe(
        "Surcharge, pour CETTE zone, de `resourceServer.subjectPolicy` — comment le sujet d'un jeton TIERS devient un utilisateur. Omis (défaut) = la politique globale. Sert à faire cohabiter une zone d'appelants machine (« ephemeral » : aucun compte local exigé) et une zone de personnes (« require ») dans la même application ; une politique globale ne sait pas l'exprimer. N'a de sens que si la zone liste `external-jwt` : déclarée ailleurs, le boot la refuse.",
      ),
    ephemeralRoles: z
      .array(z.string().min(1))
      .optional()
      .describe(
        "Rôles accordés à l'appelant accepté par CETTE zone en mode « ephemeral ». Exige `subjectPolicy: \"ephemeral\"` écrit dans la zone même : un pouvoir local ne s'hérite pas d'un réglage écrit ailleurs. Une zone qui déclare « ephemeral » sans ses rôles n'en accorde AUCUN — jamais ceux de `resourceServer.ephemeralRoles`, qui protègent une autre surface.",
      ),
  })
  .refine(
    (area) =>
      area.subjectPolicy === undefined ||
      area.authenticators.includes("external-jwt"),
    {
      error:
        "subjectPolicy ne s'applique qu'aux jetons tiers : la zone doit lister l'authenticator « external-jwt »",
      path: ["subjectPolicy"],
    },
  )
  .refine(
    (area) =>
      area.ephemeralRoles === undefined || area.subjectPolicy === "ephemeral",
    {
      error:
        'ephemeralRoles exige subjectPolicy: "ephemeral" écrit dans la MÊME zone — un pouvoir local ne s\'hérite pas',
      path: ["ephemeralRoles"],
    },
  );

const corsSchema = z
  .strictObject({
    enabled: z.boolean().default(true).describe("Active la gestion CORS."),
    origins: z
      .array(z.string())
      .default([])
      .describe(
        "Whitelist d'origines. JAMAIS '*' avec credentials. Ces origines sont AUSSI " +
          'de confiance pour le CSRF — sauf "null", retiré avec un WARNING : une ' +
          "origine opaque (iframe en bac à sable, file://) vaut tout site.",
      ),
    credentials: z
      .boolean()
      .default(false)
      .describe(
        "Autorise les cookies cross-origin (exige une whitelist d'origines).",
      ),
    methods: z
      .array(z.string())
      .default(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]),
    allowedHeaders: z
      .array(z.string())
      .default(["Authorization", "Content-Type", "X-Requested-With"]),
    exposedHeaders: z.array(z.string()).default([]),
    maxAgeS: z
      .number()
      .int()
      .default(600)
      .describe("Cache préflight (secondes)."),
    readiness: z
      .strictObject({
        enabled: z
          .boolean()
          .default(false)
          .describe(
            "Laisse les origines de `origins` LIRE la sonde de mise en service " +
              "(`GET` sur `health.readinessPath` de @nodefony/http) — pour une page " +
              "d'attente qui affiche le démarrage. `/livez` reste fermé. Fermé par " +
              "défaut : une page autorisée apprend si un serveur tourne ET s'il est prêt.",
          ),
        allowNullOrigin: z
          .boolean()
          .default(false)
          .describe(
            "Accepte aussi `Origin: null` (page ouverte en `file://`) sur la SEULE " +
              "sonde. `null` n'identifie personne — iframe en bac à sable, `data:` — : " +
              "l'activer revient à laisser TOUT site lire l'état prêt / pas prêt. À " +
              "réserver à un appareil kiosque ; préférer une page servie sur une " +
              'origine nommée. Ne jamais écrire "null" dans `origins`.',
          ),
      })
      .default(() => ({ enabled: false, allowNullOrigin: false }))
      .describe(
        "Sonde de mise en service lisible depuis une page (GET seulement, jamais " +
          "`*`, jamais de credentials). Origines = `origins`, privée de `*` et de `null`.",
      ),
  })
  .describe("Cross-Origin Resource Sharing.")
  .refine((c) => !(c.credentials && c.origins.includes("*")), {
    error:
      "CORS: credentials=true est INCOMPATIBLE avec origins:['*'] (le navigateur le refuse, OWASP). Lister les origines explicitement.",
  });

const csrfSchema = z
  .strictObject({
    enabled: z
      .boolean()
      .default(true)
      .describe(
        "Défense CSRF par défaut (Fetch Metadata + SameSite + Origin).",
      ),
    fetchMetadata: z
      .boolean()
      .default(true)
      .describe(
        "Défense PRIMAIRE : rejette les mutations cross-site via Sec-Fetch-Site (tamponné par le navigateur, infalsifiable — modèle Go 1.25 CrossOriginProtection).",
      ),
    sameSite: z.enum(["Strict", "Lax", "None"]).default("Lax"),
    checkOrigin: z
      .boolean()
      .default(true)
      .describe(
        "Fallback : compare Origin/Referer aux origines de l'app sur les méthodes mutantes (vieux navigateurs sans Sec-Fetch-*).",
      ),
    strictSameSite: z
      .boolean()
      .default(false)
      .describe(
        "Politique sur Sec-Fetch-Site: same-site (un SOUS-DOMAINE de la même famille déclenche la mutation). false (défaut) = tolérant (sous-domaines de confiance) ; true = ne tolérer QUE same-origin + none (déploiement multi-tenant / sous-domaine non maîtrisé). ⚠️ distinct de l'attribut cookie `sameSite` ci-dessus.",
      ),
    trustedOrigins: z
      .array(z.string())
      .default([])
      .describe(
        "Origines ALIAS légitimes de l'app (façades multi-domaine, ex. ['https://app.example.org']) — autorisées MÊME en cross-site, sur Fetch Metadata ET fallback. Distinct de `cors.origins` (qui, lui, ouvre AUSSI la lecture CORS des réponses) : un simple alias de domaine ne doit pas exposer les réponses au JS tiers. Match exact d'origine (scheme://host[:port]). \"null\" est retiré au démarrage avec un WARNING : une origine opaque vaut tout site.",
      ),
    secret: z
      .string()
      .min(16)
      .optional()
      .describe(
        "Secret HMAC du token synchronizer (`@CsrfProtect`, défense en profondeur opt-in). PROD : fixer via env (≥16 car.) — DOIT être PARTAGÉ entre process (cluster) sinon les tokens d'un pod sont rejetés par un autre. DEV : si absent, un secret éphémère est généré au boot (re-généré à chaque restart → invalide les tokens en cours). Sans valeur, `@CsrfProtect` fonctionne en dev mais N'EST PAS sûr en cluster.",
      ),
  })
  .describe(
    "Cross-Site Request Forgery — Fetch Metadata d'abord (OWASP 2025) ; token synchronizer = opt-in @CsrfProtect.",
  );

const headersSchema = z
  .strictObject({
    enabled: z
      .boolean()
      .default(true)
      .describe(
        "Couche APPLICATIVE des en-têtes de sécurité : CSP, Referrer-Policy, " +
          "COOP/COEP/CORP, Origin-Agent-Cluster, Permissions-Policy. `false` les " +
          "coupe tous. Le transport (X-Content-Type-Options, X-Frame-Options, " +
          "HSTS) n'en dépend pas : il se règle dans `http.securityHeaders`. " +
          'Couper la seule CSP : `csp: ""`.',
      ),
    hsts: z
      .boolean()
      .default(true)
      .meta({
        reserved: true,
        description:
          "INERTE ICI — l'en-tête est posé par @nodefony/http sur toute réponse " +
          "(couvre statics, erreurs et serveur nu ; une seule source par en-tête). " +
          "Pour le régler : `http.securityHeaders.strictTransportSecurity` " +
          "(`null` pour ne pas émettre l'en-tête).",
      }),
    hstsMaxAgeS: z
      .number()
      .int()
      .default(31536000)
      .meta({
        reserved: true,
        description:
          "INERTE ICI — pour régler la durée : " +
          "`http.securityHeaders.strictTransportSecurity.maxAge`.",
      }),
    csp: z
      .string()
      .default(
        // Source UNIQUE du défaut CSP (l'ancienne copie « réf humaine » de
        // config.ts est supprimée — plus de divergence runtime ≠ Zod possible).
        "default-src 'self'; script-src 'nonce-{{nonce}}' 'strict-dynamic' 'self'; style-src 'self' 'unsafe-inline' 'nonce-{{nonce}}'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests",
      )
      .describe(
        "Content-Security-Policy « secure-but-usable ». `script-src` : `{{nonce}}` (substitué par requête si `cspNonces`) et `'strict-dynamic'` — un navigateur CSP3 ignore alors `'self'`, gardé en repli CSP2. `style-src` : le nonce ferme l'exfiltration par `<style>` injecté ; `'unsafe-inline'` n'y joue que là où le nonce est retiré (CSP2+ l'ignore en présence d'un nonce), et `style-src-attr 'unsafe-inline'` tolère les attributs `style=` (ADR-0024 §C2) ; un document servi tel quel (fichier statique) reçoit la politique sans nonce ni `'strict-dynamic'` (ADR-0024 §C1) = défense XSS ; le reste couvre les besoins réels (img/font inline, blobs, fetch/WS same-origin, workers) + durcissements (object 'none', base-uri/form-action 'self'). `upgrade-insecure-requests` n’est posé que sur une page servie en https (proxy de confiance compris) ; le retirer de cette chaîne le coupe partout.",
      ),
    cspSources: z
      .record(z.string(), z.record(z.string(), z.array(z.string())))
      .default({})
      .describe(
        "Sources AJOUTÉES à la politique `csp` sans la réécrire, par contribution " +
          'nommée : `{ cdn: { "img-src": ["https://cdn.example.com"] } }`. Indexé ' +
          "par NOM et non par directive : la fusion de configuration remplace un " +
          "tableau case par case, deux contributions nommées coexistent (une " +
          "application et un module, par exemple) ; un même nom écrit deux fois est " +
          "un remplacement. Fusionné par la même règle que les contributions des " +
          "modules ; une contribution malformée est ignorée et journalisée, une " +
          "source ouverte à tout hôte est gardée (choix de l'application) et dite. " +
          'Sans effet quand `csp` vaut `""`.',
      ),
    cspNonces: z
      .boolean()
      .default(true)
      .describe("Nonce CSP par requête (bloque l'inline non signé)."),
    cspReport: z
      .union([z.boolean(), z.string()])
      .default(true)
      .describe(
        "Rapports de violation CSP (ADR-0024 §C7). `true` : la politique les " +
          "demande (`report-uri` + `report-to`, en-tête `Reporting-Endpoints`) et " +
          "l'application les reçoit sur `/nodefony/security/api/csp-report` — " +
          "corps borné, quota par adresse, URL expurgées, mémoire seule —, lus par " +
          "`GET /nodefony/security/api/csp-reports` (administrateur). Une chaîne : " +
          "l'URL de votre propre collecteur (chemin absolu ou https). `false` : " +
          'aucun rapport. Sans effet quand `csp` vaut `""` ou déclare déjà ' +
          "`report-uri`/`report-to`. Une URL malformée est retirée et journalisée.",
      ),
    /**
     * @deprecated Inerte : régler `http.securityHeaders.frameOptions`, qui pilote
     * `X-Frame-Options` ET `frame-ancestors` (ADR-0024 §C5). Retrait à la
     * prochaine version majeure.
     */
    // oxlint-disable-next-line typescript/no-deprecated -- la clé reste au schéma jusqu'à la majeure suivante : retirée, Zod la supprimerait sans un mot chez qui l'écrit (docs/guides/compatibilite.md)
    frameguard: z
      .enum(["deny", "sameorigin"])
      .default("deny")
      .meta({
        reserved: true,
        deprecated: true,
        description:
          "DÉPRÉCIÉ, INERTE — remplacé par `http.securityHeaders.frameOptions` " +
          "(`DENY` | `SAMEORIGIN` | `null`), qui pilote `X-Frame-Options` ET " +
          "`frame-ancestors` et couvre aussi les statiques et les erreurs. " +
          "Retrait à la prochaine version majeure.",
      }),
    noSniff: z
      .boolean()
      .default(true)
      .meta({
        reserved: true,
        description:
          "INERTE ICI — posé par @nodefony/http (couvre aussi statics et erreurs). " +
          "Pour le régler : `http.securityHeaders.contentTypeOptions` " +
          "(`nosniff`, ou `null` pour désactiver).",
      }),
    referrerPolicy: z
      .enum([
        "no-referrer",
        "no-referrer-when-downgrade",
        "same-origin",
        "origin",
        "strict-origin",
        "origin-when-cross-origin",
        "strict-origin-when-cross-origin",
        "unsafe-url",
      ])
      .default("no-referrer")
      .describe(
        "Referrer-Policy (W3C, ensemble fini → complété + validé). Posé par security (applicatif).",
      ),
    hidePoweredBy: z
      .boolean()
      .default(true)
      .meta({
        reserved: true,
        description:
          "INERTE — sans objet sous Nodefony, qui n'émet jamais de X-Powered-By " +
          "(contrairement à Express). L'en-tête `Server` est géré par " +
          "@nodefony/http. Rien à activer : il n'y a rien à retirer.",
      }),
    // ── Avancés : optionnels (non posés par défaut ; commentés dans config.ts) ──
    coop: z
      .enum(["same-origin", "same-origin-allow-popups", "unsafe-none"])
      .optional()
      .describe("Cross-Origin-Opener-Policy (isolation Spectre)."),
    coep: z
      .enum(["require-corp", "credentialless", "unsafe-none"])
      .optional()
      .describe(
        "Cross-Origin-Embedder-Policy (require-corp casse les ressources tierces non-CORP).",
      ),
    corp: z
      .enum(["same-origin", "same-site", "cross-origin"])
      .optional()
      .describe("Cross-Origin-Resource-Policy."),
    corpByPath: z
      .record(
        z
          .string()
          .regex(
            /^\/(?:[^/?#\s]+\/)*$/,
            "un préfixe de chemin commence ET finit par « / » (`/mail/`) : `/mail` couvrirait aussi `/mailbox/`",
          ),
        z.enum(["same-origin", "same-site", "cross-origin"]),
      )
      .default({})
      .describe(
        "Cross-Origin-Resource-Policy PAR PRÉFIXE DE CHEMIN, à la place de `corp` " +
          'pour ce qui est servi dessous : `{ "/mail/": "cross-origin" }` laisse un ' +
          "webmail afficher les images d'un courriel quand le reste du site garde " +
          "`same-origin`. Le préfixe le plus long l'emporte ; chemin comparé sous sa " +
          "forme normalisée (WHATWG URL). N'ouvrir que des ressources PUBLIQUES : " +
          "`cross-origin` les rend chargeables par toute origine.",
      ),
    originAgentCluster: z
      .boolean()
      .optional()
      .describe("Origin-Agent-Cluster (isolation mémoire par origine)."),
    permissionsPolicy: z
      .string()
      .optional()
      .describe(
        "Permissions-Policy (désactive caméra/micro/géo… des API navigateur).",
      ),
  })
  .describe(
    "En-têtes HTTP de sécurité (HSTS, CSP+nonces, frameguard, noSniff… + avancés optionnels).",
  );

// Throttling de login NIST SP 800-63B : backoff PROGRESSIF par identifiant
// saisi, JAMAIS de verrouillage dur (un lockout au N-ième échec offrirait à
// l'attaquant un déni de service gratuit sur le compte de sa victime). Bloqué
// → 429 + `Retry-After` (RFC 6585). Le verrouillage ADMINISTRATIF reste
// `IUser.isLocked()` (décision humaine, pas automatique).
const rateLimitSchema = z
  .strictObject({
    enabled: z
      .boolean()
      .default(true)
      .describe(
        "Throttling de login (NIST SP 800-63B) : backoff progressif par identifiant, jamais de lockout dur.",
      ),
    freeAttempts: z
      .number()
      .int()
      .min(1)
      .default(3)
      .describe("Échecs consécutifs tolérés sans délai (fautes de frappe)."),
    baseDelayS: z
      .number()
      .int()
      .min(1)
      .default(1)
      .describe(
        "Délai initial (s) après freeAttempts — double à chaque échec suivant.",
      ),
    capDelayS: z
      .number()
      .int()
      .min(1)
      .default(900)
      .describe("Plafond du délai (s) — 900 = 15 min."),
    maxTracked: z
      .number()
      .int()
      .min(100)
      .default(10000)
      .describe(
        "Borne du nombre d'identifiants suivis en mémoire (anti-fuite, éviction des plus anciens).",
      ),
  })
  .describe("Throttling de login (backoff progressif NIST).");

const jwtSchema = z
  .strictObject({
    enabled: z.boolean().default(true),
    alg: z.enum(["EdDSA", "RS256"]).default("EdDSA"),
    accessTtlS: z
      .number()
      .int()
      .default(900)
      .describe("TTL access token (15 min)."),
    refreshTtlS: z
      .number()
      .int()
      .default(604800)
      .describe("TTL refresh token (7 jours)."),
    rotateRefresh: z
      .boolean()
      .default(true)
      .describe("Rotation du refresh token (OWASP)."),
    jwks: z
      .boolean()
      .default(true)
      .describe(
        "Publie le jeu de clés publiques sur `/.well-known/jwks.json` et les métadonnées d'émetteur sur `/.well-known/oauth-authorization-server` (RFC 8414) — de quoi rendre cette app DÉCOUVRABLE par un tiers qui vérifie ses jetons. Sans `issuer` en URL https, rien n'est publié (avertissement au boot). Le `kid` (rotation) est posé indépendamment de ce drapeau.",
      ),
    audiences: z
      .array(z.string())
      .default([])
      .describe(
        "Audiences acceptées à la vérification ET **demandables à l'émission** (claim `aud`, RFC 8707) — une liste BLANCHE de ressources, pas une simple valeur par défaut. Un client nomme sa cible par le paramètre `resource` du grant ; absente de cette liste, la demande est REFUSÉE (`invalid_target`, RFC 8707 §2) au lieu d'être servie avec l'audience par défaut — sans quoi tout porteur d'un identifiant valide obtiendrait un jeton pour la ressource de son choix. La PREMIÈRE entrée est l'audience par défaut (jeton demandé sans `resource`). Vide = l'audience de l'app (= `issuer`). Déclarer ici l'URI canonique d'une ressource protégée (porte MCP, API interne) est ce qui la rend joignable avec un jeton émis par cette application. La validation d'audience est OBLIGATOIRE côté resource (RFC 9700).",
      ),
    issuer: z
      .string()
      .optional()
      .describe(
        "Émetteur (claim `iss`, RFC 7519). Omis = `\"nodefony\"` — suffisant tant que l'app émet ET vérifie ses propres jetons, mais PAS publiable (RFC 8414 §2 exige une URL https) : sans valeur explicite, aucune découverte n'est offerte. Ne se DEVINE pas — derrière un relais, `Host`/`X-Forwarded-*` viennent du client. STABLE : gravé dans chaque jeton déjà émis, le changer les invalide.",
      ),
    keystore: z
      .strictObject({
        keySetJson: z
          .string()
          // Lu au DÉMARRAGE, pas au premier jeton : une variable mal collée
          // donnait sinon une 500 à la première requête, loin de sa cause. Le
          // message ne recopie jamais la valeur — elle porte la clé privée.
          .refine(
            (json) => {
              try {
                parseKeySet(json);
                return true;
              } catch {
                return false;
              }
            },
            {
              error:
                "jeu de clés illisible — attendu le JSON produit par `npx nodefony security:secrets --jwt-keyset` ({ active, keys: [JWK privé avec kid] }), sur une ligne",
            },
          )
          .optional()
          .describe(
            "JWK Set (clé(s) privée(s) Ed25519) PARTAGÉ par tous les process de l'app (pods, workers de cluster) — variable `NF_JWT_KEYSET` d'une application générée. SECRET, jamais loggé. Présent = source `env`, prioritaire sur `dir`.",
          ),
        dir: z
          .string()
          .optional()
          .describe(
            "Dossier de persistance `keyset.json` (chmod 600), généré si absent — opt-in dev/VPS. Sans `keySetJson` ni `dir` = clé ÉPHÉMÈRE en mémoire + warning (refresh non durables).",
          ),
      })
      .default(() => ({}))
      .describe(
        "Source du matériel de signature JWT (priorité) : env (`keySetJson`) → fichier (`dir`) → mémoire+warn. SecretProvider (Vault/KMS) = P16.",
      ),
  })
  .describe(
    "JWT — réservé API service↔service / agents (le web/navigateur utilise la session BFF).",
  );

const tokenStoreSchema = z
  .strictObject({
    store: z
      .string()
      .default("auto")
      .describe(
        "Store de jetons (refresh/PAT/denylist) : auto [défaut] (infra database → drizzle/mongoose ; sinon sqlite local si drizzle chargé ; sinon repli memory volatil ; `NF_STORE` passe AVANT tout cela et force le backend pour toutes les briques `auto`)|memory|drizzle|mongoose|redis. Pluggable (`registerTokenStore`). Memory = dev/tests (volatil, non partagé). Vocabulaire unifié : données = `store`.",
      ),
    gcIntervalS: z
      .number()
      .int()
      .min(0)
      .default(600)
      .describe(
        "Intervalle de purge des jetons expirés (s). 0 = désactivé. CHAQUE process purge son store (un store local DOIT être purgé par process).",
      ),
    gcJitter: z
      .boolean()
      .default(true)
      .describe(
        "Étale le gc d'un délai aléatoire (0..interval) par process — évite les balayages simultanés sur un store partagé en cluster.",
      ),
    retentionRevokedDays: z
      .number()
      .int()
      .min(0)
      .default(30)
      .describe(
        "Rétention (jours) d'un PAT révoqué SANS expiration (fenêtre d'audit) avant purge.",
      ),
  })
  .describe(
    "Store de jetons serveur (refresh, PAT, denylist `jti`, seuil de révocation par porteur) + maintenance gc.",
  );

const passkeysSchema = z
  .strictObject({
    enabled: z
      .boolean()
      .default(true)
      .describe(
        "Active WebAuthn/passkeys (MFA phishing-resistant, NIST AAL2).",
      ),
    rpId: z
      .string()
      .optional()
      .describe(
        "Relying Party ID (domaine) de BASE. Omis = domaine de l'app au boot. Toute requête servie sous ce domaine ou un de ses sous-domaines l'emploie ; un autre hôte accepté par `http.trustedHosts` obtient son propre rpId, un hôte hors liste est refusé (421). Un domaine international s'écrit tel quel : il est converti en punycode (`xn--…`) au démarrage, forme que présente le navigateur.",
      ),
    rpName: z
      .string()
      .optional()
      .describe(
        "Nom lisible de la Relying Party affiché dans l'invite OS/navigateur. Omis = nom de l'app.",
      ),
    origins: z
      .array(z.string())
      .default([])
      .describe(
        "Origines autorisées aux cérémonies (`scheme://hôte[:port]`). Vide = origine de l'app. Converties en punycode au démarrage ; une entrée qui n'est pas une origine est écartée et nommée en ERROR.",
      ),
    userVerification: z
      .enum(["required", "preferred", "discouraged"])
      .default("preferred")
      .describe(
        "Vérification utilisateur (biométrie/PIN) exigée par l'authenticator. Défaut: preferred.",
      ),
    residentKey: z
      .enum(["required", "preferred", "discouraged"])
      .default("preferred")
      .describe(
        "Credential découvrable (passkey usernameless : login sans saisir l'identifiant). Défaut: preferred. 'discouraged' EMPÊCHE le login : la cérémonie anonyme ne cible aucun credential (anti-énumération), elle compte sur la découverte par l'authenticator — un WARNING le rappelle au boot.",
      ),
    authenticatorAttachment: z
      .enum(["platform", "cross-platform", "any"])
      .default("platform")
      .describe(
        "Type d'authentificateur à l'enregistrement. 'platform' = biométrie intégrée (Touch ID/Windows Hello, PAS de QR) [défaut] ; 'cross-platform' = clé externe/téléphone (YubiKey, QR) ; 'any' = les deux (le navigateur propose, QR possible).",
      ),
    attestation: z
      .enum(["none", "direct", "enterprise"])
      .default("none")
      .describe(
        "Conveyance d'attestation demandée au navigateur. Défaut 'none' (passkeys grand public — vie privée). 'direct'/'enterprise' font TRANSMETTRE l'attestation, mais Nodefony ne la confronte à AUCUNE liste de modèles : ni métadonnées FIDO (MDS), ni certificats racines fabricant, et l'AAGUID n'est pas conservé. Le réglage ne suffit donc PAS à tenir un AAL3 régulé — il le prépare. Un WARNING au boot le rappelle si la valeur n'est pas 'none'.",
      ),
    timeoutMs: z
      .number()
      .int()
      .positive()
      .default(60_000)
      .describe(
        "Délai (ms) laissé à l'utilisateur pour compléter une ceremony (navigator.credentials.*). Défaut: 60000.",
      ),
    maxPerUser: z
      .number()
      .int()
      .positive()
      .default(20)
      .describe(
        "Plafond de passkeys enregistrées par utilisateur (409 au-delà). Borne `allowCredentials`/`excludeCredentials`, chargés ENTIERS à chaque cérémonie : sans plafond, un compte qui enrôle en masse fait grossir la réponse du défi de login — déclenchable par un anonyme qui poste son identifiant — et dépasse le `maxCredentialCountInList` des authenticators CTAP2. Défaut: 20 (large pour un humain : appareils + clés physiques + renouvellements).",
      ),
    challengeTtlS: z.number().int().positive().default(300).meta({
      reserved: true,
      description:
        "RÉSERVÉ — non câblé. Durée de vie (s) prévue du challenge serveur (anti-replay). Aujourd'hui le challenge suit la session ; ce TTL dédié n'est lu par aucun authenticator. Défaut: 300 (5 min).",
    }),
    store: z
      .string()
      .default("auto")
      .describe(
        "Backend de stockage des credentials : auto [défaut] (infra database déclarée → drizzle/mongoose ; sinon sqlite local si drizzle chargé ; sinon repli memory volatil ; `NF_STORE` passe AVANT tout cela et force le backend pour toutes les briques `auto`)|memory|drizzle|mongoose|redis. Pluggable (`registerWebAuthnStore`). 'memory' = dev/tests (volatil, perdu au redémarrage — les passkeys enregistrés deviennent inutilisables). Persistance = adapter durable auto-enregistré par le module chargé.",
      ),
  })
  .describe("Passkeys (WebAuthn L3 / FIDO2) — synced par défaut.");

const totpSchema = z
  .strictObject({
    enabled: z
      .boolean()
      .default(true)
      .describe(
        "Active le 2FA TOTP (RFC 6238, codes à usage unique d'une app d'authentification : Google Authenticator, Authy…).",
      ),
    issuer: z
      .string()
      .optional()
      .describe(
        "Émetteur affiché dans l'app d'authentification (label du QR). Omis = nom de l'app.",
      ),
    algorithm: z
      .enum(["SHA1", "SHA256", "SHA512"])
      .default("SHA1")
      .describe(
        "Fonction HMAC du code. SHA1 = compat maximale (Google Authenticator) [défaut].",
      ),
    digits: z
      .number()
      .int()
      .min(6)
      .max(8)
      .default(6)
      .describe("Nombre de chiffres du code (RFC 4226 §5.3 : 6 minimum)."),
    period: z
      .number()
      .int()
      .positive()
      .default(30)
      .describe(
        "Période d'un code en secondes (RFC 6238 §5.2 : 30 recommandé).",
      ),
    window: z
      .number()
      .int()
      .nonnegative()
      .default(1)
      .describe(
        "Tolérance de dérive d'horloge (± N pas). RFC 6238 §5.2 : « at most one time step » → 1 [défaut]. Plus = surface d'attaque accrue.",
      ),
    recoveryCodes: z
      .number()
      .int()
      .positive()
      .default(10)
      .describe(
        "Nombre de codes de récupération générés à l'activation (NIST SP 800-63B « look-up secrets », usage unique, affichés 1×).",
      ),
    encryptionKey: z
      .string()
      .optional()
      .describe(
        "Clé de chiffrement AES-256-GCM du secret TOTP au repos (fournie par l'app depuis env, ≥ 32 octets après décodage). Omise = clé éphémère dérivée + WARNING (dev mono-process) ; en prod multi-pod, REQUISE (un secret 2FA déchiffrable doit l'être par tous les pods, et jamais en clair).",
      ),
    store: z
      .string()
      .default("auto")
      .describe(
        "Backend de stockage du secret : auto [défaut, forçable par `NF_STORE`] | memory | drizzle | mongoose — plus tout backend ajouté par `registerTotpStore` (la liste qui fait foi est celle de l'écran Stores de Studio, pas ce texte). Les deux backends DURABLES le portent : sur une infra SQL comme sur une infra Mongo, `auto` trouve un store persistant. ⚠️ @nodefony/redis n'en enregistre pas : avec Redis pour seule infra, `auto` se replie sur `memory` (repli tracé au boot, et WARNING en production) — les secrets 2FA seraient perdus au redémarrage, verrouillant les utilisateurs hors de leur second facteur.",
      ),
  })
  .describe(
    "2FA TOTP (RFC 6238) — second facteur step-up au login. Secret chiffré au repos, codes de récupération hachés.",
  );

// Algorithmes de signature acceptables pour un jeton émis AILLEURS. Tous
// asymétriques, et l'enum en est la seule garde nécessaire : les clés arrivent
// d'un jeu PUBLIC, donc un algorithme à secret partagé (`HS*`) transformerait
// la clé publique de l'émetteur — que tout le monde peut lire — en secret de
// signature (RFC 8725 §2.1). Ce qui n'est pas dans cette liste n'existe pas.
const remoteJwtAlgSchema = z.enum([
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
  "Ed25519",
]);

// Adresse où LIRE les métadonnées d'un émetteur quand elle diffère de lui
// (service interne d'un cluster). Une seule déclaration pour le fournisseur
// de connexion et l'émetteur de confiance du serveur de ressource.
const discoveryUrlSchema = z
  .string()
  .refine((value) => {
    try {
      parseDiscoveryUrl(value);
      return true;
    } catch {
      return false;
    }
  }, "adresse http(s) complète du document attendue, sans identifiants ni fragment")
  .optional()
  .describe(
    "Adresse COMPLÈTE où lire le document de métadonnées, quand l'application ne joint pas l'émetteur par son adresse publique — en Kubernetes, le service interne : « http://keycloak.sso:8080/realms/app/.well-known/openid-configuration ». Seul le lieu de lecture change : le document doit toujours se déclarer de `issuer` (RFC 8414 §3.3), sinon refus. Les points appelés de serveur à serveur (jeton, clés) peuvent alors être en http sur l'origine exacte de cette adresse ; le point d'autorisation, où le navigateur est envoyé, reste en https. Keycloak publie ses points internes avec `--hostname-backchannel-dynamic=true`. Omis = découverte sur l'émetteur.",
  );

const trustedIssuerSchema = z.strictObject({
  issuer: z
    .string()
    .min(1)
    .describe(
      "Identifiant de l'émetteur (claim `iss`), en https, sans requête ni fragment (RFC 8414 §2) — ex. « https://auth.example.com/realms/mon-royaume ». C'est une ALLOWLIST : un jeton dont l'`iss` n'est pas ici est refusé avant toute requête sortante.",
    ),
  discoveryUrl: discoveryUrlSchema,
  jwksUri: z
    .string()
    .optional()
    .describe(
      "Jeu de clés publiques de l'émetteur. Omis = découvert par les points bien connus RFC 8414/OpenID (3 URL essayées dans l'ordre normatif). Déclaré = aucune découverte (émetteur sans métadonnées, ou démarrage à froid sans requête).",
    ),
  algorithms: z
    .array(remoteJwtAlgSchema)
    .min(1)
    .default(["RS256", "ES256", "EdDSA"])
    .describe(
      "Algorithmes de signature acceptés — allowlist SERVEUR (RFC 8725 §3.1) : l'algorithme n'est jamais déduit de l'en-tête du jeton. Restreindre à ce que l'émetteur utilise réellement.",
    ),
  typ: z
    .string()
    .optional()
    .describe(
      "Valeur exigée de l'en-tête `typ` — « at+jwt » pour un émetteur conforme RFC 9068. Non exigé par défaut : le parc réel est inégal, et la séparation entre jetons est déjà portée par l'audience, qui n'est pas facultative.",
    ),
  requiredClaims: z
    .array(z.string())
    .default([])
    .describe(
      'Claims dont la PRÉSENCE est exigée, en plus de `iss`, `aud`, `exp` et `iat` (toujours obligatoires, RFC 9068 §2.2 ; un `iat` daté du futur est refusé). Ex. `["sub"]` pour refuser un jeton sans sujet identifiable.',
    ),
  subjectMapping: z
    .enum(["prefixed", "subject"])
    .default("prefixed")
    .describe(
      "Comment le sujet (`sub`) de CET émetteur devient un identifiant dans l'espace de noms local. « prefixed » (défaut) : l'identifiant cherché est « <issuer>#<sub> » — deux émetteurs ne peuvent pas se disputer un compte, et surtout aucun sujet étranger ne peut tomber par hasard sur un identifiant local existant. « subject » : le `sub` est cherché TEL QUEL, l'ancien comportement — à ne déclarer que si l'on maîtrise l'espace de noms de cet émetteur, typiquement parce qu'il EST cette application (jetons maison) ou parce que ses sujets sont déjà des identifiants locaux. 🔴 Le défaut n'est pas un réglage de confort : un annuaire où l'utilisateur choisit son identifiant permet de présenter `sub: \"admin\"`, et « subject » rattache alors le porteur au compte local du même nom. `sub` n'est unique que dans l'espace de son émetteur (OIDC Core §2) — l'identité est la paire, jamais le sujet seul.",
    ),
});

const resourceServerSchema = z
  .strictObject({
    issuers: z
      .array(trustedIssuerSchema)
      .default([])
      .describe(
        "Émetteurs TIERS dont l'application accepte les jetons. Les jetons signés par l'application elle-même n'ont pas à y figurer : dès que `jwt.enabled`, le service `accessTokenVerifier` les reconnaît, et les juge par les règles de l'authentificateur `jwt` (révocation, compte actif). VIDE (défaut) = aucun jeton tiers n'est vérifiable ; avec `jwt.enabled: false`, le service n'est pas posé et une porte protégée refusera de servir plutôt que d'accepter des porteurs qu'elle ne sait pas lire. Une liste INVALIDE n'en pose aucun, jetons locaux compris.",
      ),
    subjectPolicy: z
      .enum(["require", "ephemeral"])
      .default("require")
      .describe(
        "Comment le sujet d'un jeton tiers (`sub`) devient un utilisateur de CETTE application. « require » (défaut) : le sujet doit correspondre à un compte local (`loadUserByIdentifier`) — absent, désactivé ou verrouillé, l'accès est refusé. « ephemeral » : aucun compte local n'est exigé ni créé, l'appelant vit le temps de la requête avec les rôles de `ephemeralRoles` — c'est le mode de l'appelant PUREMENT machine (agent, service). Le défaut est « require » parce qu'un jeton d'un annuaire d'entreprise vaut pour des milliers de comptes : l'accepter d'office ferait de cet annuaire l'unique autorité d'accès à l'application, et supprimerait la seconde décision — locale — qui est la raison d'être du pare-feu.",
      ),
    ephemeralRoles: z
      .array(z.string().min(1))
      .default([])
      .describe(
        "Rôles accordés à un appelant accepté en mode « ephemeral ». VIDE par défaut, et ce n'est pas une omission : sans rôle, l'appelant ne passe aucun `@IsGranted` et n'est autorisé que par ses SCOPES (`@RequireScope`), qui viennent du jeton et sont bornés par le serveur d'autorisation. Y écrire un rôle revient à accorder un pouvoir local à quiconque détient un jeton valide pour cette ressource — à faire sciemment, jamais par confort.",
      ),
    timeoutMs: z
      .number()
      .int()
      .min(100)
      .default(5000)
      .describe(
        "Délai maximal d'une requête vers l'émetteur (découverte + clés).",
      ),
    cooldownMs: z
      .number()
      .int()
      .min(0)
      .default(30000)
      .describe(
        "Fenêtre pendant laquelle le jeu de clés n'est PAS redemandé après un succès. Protège l'émetteur d'un flot de jetons portant des `kid` inconnus.",
      ),
    cacheMaxAgeMs: z
      .number()
      .int()
      .min(0)
      .default(600000)
      .describe(
        "Âge maximal du jeu de clés en cache (10 min) — au-delà, rafraîchi à la prochaine vérification. Borne le délai de prise en compte d'une rotation de clés.",
      ),
    clockToleranceS: z
      .number()
      .int()
      .min(0)
      .max(300)
      .default(5)
      .describe(
        "Tolérance d'horloge sur `exp`/`nbf` (s). Couvre la dérive entre l'émetteur et cette machine, sans prolonger utilement un jeton expiré.",
      ),
  })
  .describe(
    "Rôle SERVEUR DE RESSOURCE — accepter des jetons émis par un serveur d'autorisation TIERS (Keycloak, Auth0, Entra, agents). Distinct de `jwt`, qui décrit les jetons que Nodefony émet lui-même. Alimente le service `accessTokenVerifier` (contrat `IAccessTokenVerifier` du cœur), consommé par toute porte protégée — serveur MCP aujourd'hui, portes agentiques ensuite.",
  );

const tokenExchangeSchema = z
  .strictObject({
    enabled: z
      .boolean()
      .default(false)
      .describe(
        "Délégation RFC 8693 (agent agit on-behalf-of un user, chaîne `act` auditable). Slot P12 — non implémenté.",
      ),
  })
  .describe("Token Exchange (RFC 8693) — délégation agents/services.");

const apiKeysSchema = z
  .strictObject({
    enabled: z.boolean().default(true),
    prefix: z
      .string()
      .min(1)
      .max(12)
      .regex(/^[a-z0-9]+$/, "préfixe = minuscules/chiffres (charset base64url)")
      .default("nf")
      .describe(
        "Marque des clés émises. Format : `<prefix>_<pubid><secret><crc>` — UN SEUL séparateur `_`, le reste est positionnel (8 + 43 + 6 caractères), car le charset base64url contient lui-même `_` et `-` : découper une clé sur les `_` la casse. Ex. « nf » → `nf_a1b2c3d4XXXX…z9z9z9`, dont `nf_a1b2c3d4` est l'identifiant public affichable.",
      ),
    defaultExpiryDays: z
      .number()
      .int()
      .positive()
      .nullable()
      .default(90)
      .describe("Expiration par défaut (null = jamais)."),
    lastUsedThrottleS: z
      .number()
      .int()
      .nonnegative()
      .default(60)
      .describe(
        "Coalescence d'écriture de `lastUsedAt` (s) — n'écrit pas le store à " +
          "chaque requête (règle perf). 0 = écrit à chaque usage.",
      ),
    maxPerSubject: z
      .number()
      .int()
      .positive()
      .default(100)
      .describe(
        "Plafond de clés actives par porteur (anti-abus du store). Création " +
          "au-delà → 409.",
      ),
    allowedScopes: z
      .array(z.string().min(1))
      .nullable()
      .default(null)
      .describe(
        "Catalogue de scopes autorisés à la création (null = libre). " +
          "L'autorisation réelle reste les rôles frais ∩ scopes à l'usage.",
      ),
  })
  .describe(
    "Clés API (PAT style GitHub/Claude) — hashées au repos, affichées 1×.",
  );

const webhooksSchema = z
  .strictObject({
    enabled: z.boolean().default(true),
    signAlg: z
      .enum(["sha256"])
      .default("sha256")
      .meta({
        reserved: true,
        description:
          "INERTE — l'algorithme de signature est fixé à HMAC-SHA256 " +
          "(`webhookSignature.ts` `signStandardWebhook`). La seule valeur admise " +
          "(`sha256`) est déjà le comportement réel ; le slot Ed25519 " +
          "(Standard Webhooks v1a) n'est pas implémenté.",
      }),
    timestampToleranceS: z
      .number()
      .int()
      .positive()
      .default(300)
      .meta({
        reserved: true,
        description:
          "INERTE côté ÉMETTEUR — Nodefony estampille `webhook-timestamp` mais " +
          "la fenêtre anti-rejeu est appliquée par le RÉCEPTEUR (Standard " +
          "Webhooks). Le framework n'a pas de vérificateur récepteur : ce " +
          "réglage ne borne rien ici.",
      }),
    denyPrivateIps: z
      .boolean()
      .default(true)
      .describe("Bloque SSRF (IP privées / métadonnées cloud)."),
    snapshotTtlS: z
      .number()
      .int()
      .positive()
      .default(30)
      .describe(
        "Fraîcheur (secondes) du cache d'endpoints qui sert au routage des " +
          "livraisons. Un pod ne voit PAS les endpoints créés par un autre pod : " +
          "le store est partagé, pas le cache. Passé ce délai, le premier " +
          "événement d'audit déclenche une relecture en arrière-plan (aucun " +
          "timer, aucun coût sans trafic) — donc la propagation entre pods est " +
          "bornée par cette valeur, jamais immédiate. Baisser pour propager plus " +
          "vite (plus de lectures du store), monter si les endpoints changent rarement.",
      ),
    maxRetries: z
      .number()
      .int()
      .nonnegative()
      .default(5)
      .describe("Tentatives de livraison avant abandon."),
    autoDisableThreshold: z
      .number()
      .int()
      .nonnegative()
      .default(20)
      .describe(
        "Échecs consécutifs avant désactivation auto d'un endpoint (façon GitHub). 0 = jamais.",
      ),
    deliveryTimeoutMs: z
      .number()
      .int()
      .positive()
      .default(10000)
      .describe("Délai max d'une tentative de livraison (ms)."),
    maxConcurrent: z
      .number()
      .int()
      .positive()
      .default(8)
      .describe(
        "Livraisons simultanées max (pool) — borne la charge sortante : un endpoint lent/mort ne peut pas saturer sockets/FD.",
      ),
    maxQueue: z
      .number()
      .int()
      .positive()
      .default(1000)
      .describe(
        "File d'attente max des livraisons. Au-delà : DROP + log (webhook = best-effort, jamais de croissance mémoire illimitée).",
      ),
    allowHttp: z
      .boolean()
      .default(false)
      .describe("Autorise http:// (dev only). Prod : https:// obligatoire."),
    store: z
      .string()
      .default("auto")
      .describe(
        "Backend des endpoints : auto (suit l'infra database déclarée, repli memory) | memory (dev) | drizzle | mongoose. Câblé via registerWebhookStore().",
      ),
    encryptionKey: z
      .string()
      .optional()
      .describe(
        "Clé de chiffrement des secrets de signature au repos (HKDF→AES-256-GCM). Prod : OBLIGATOIRE (absente = webhooks OFF). Dev : clé éphémère + warn.",
      ),
  })
  .describe("Webhooks sortants signés (Standard Webhooks).");

const auditSchema = z
  .strictObject({
    enabled: z.boolean().default(true),
    store: z
      .string()
      .default("auto")
      .describe(
        "Store du journal (résolu via `auditStoreRegistry`). `auto` = suit l'infra database déclarée, repli memory (défaut) ; `memory` = per-pod, volatile, borné ; `drizzle` et `mongoose` = persistants + partagés multi-pod (auto-register par l'adapter chargé). @nodefony/redis n'en fournit pas : un journal croît sans borne et se consulte, ce n'est pas le motif d'accès d'un cache. Vocabulaire unifié : données = `store`.",
      ),
    immutable: z
      .boolean()
      .default(true)
      .meta({
        reserved: true,
        description:
          "INERTE — l'immuabilité du journal vient du contrat `IAuditStore` " +
          "(aucune méthode `update`/`delete`), pas de ce drapeau. Le passer à " +
          "`false` n'ouvre aucune mutation.",
      }),
    stream: z
      .boolean()
      .default(true)
      .meta({
        reserved: true,
        description:
          "INERTE — la diffusion realtime dépend de la présence d'abonnés WS " +
          "(canal `nodefony:audit`), pas de ce drapeau. Le journal est diffusé " +
          "dès qu'un client s'abonne.",
      }),
    retentionDays: z.number().int().default(365),
    aggregate: z
      .strictObject({
        enabled: z
          .boolean()
          .default(true)
          .describe(
            "Agrège les REFUS (failure/denied) d'une même source : un flot ne s'écrit pas d'une ligne par requête. Les succès ne sont jamais agrégés.",
          ),
        windowMs: z
          .number()
          .int()
          .positive()
          .default(60_000)
          .describe(
            "Durée d'une fenêtre, en ms, ouverte au premier refus d'une clé (catégorie, action, issue, motif, ressource, IP).",
          ),
        burst: z
          .number()
          .int()
          .nonnegative()
          .default(10)
          .describe(
            "Refus d'une clé écrits TELS QUELS par fenêtre (acteur compris) ; les suivants sont comptés, puis UNE ligne de synthèse (`metadata.aggregated`) clôt la fenêtre.",
          ),
        maxKeys: z
          .number()
          .int()
          .positive()
          .default(10_000)
          .describe(
            "Clés suivies au plus (mémoire bornée) ; au-delà, les refus se regroupent sous l'IP `*`.",
          ),
      })
      .default(() => ({
        enabled: true,
        windowMs: 60_000,
        burst: 10,
        maxKeys: 10_000,
      })),
  })
  .describe("Journal d'audit sécurité (login, accès refusé, clés, webhooks).");

const studioSchema = z
  .strictObject({
    enabled: z
      .boolean()
      .default(false)
      .describe("Console admin Studio. OFF par défaut (surtout en prod)."),
    exposure: z
      .enum(["localhost", "private", "public"])
      .default("localhost")
      .describe("Portée réseau autorisée."),
    allowedIps: z
      .array(z.string())
      .default([])
      .describe("Whitelist CIDR (deny par défaut si exposure=public)."),
    requireMfa: z
      .boolean()
      .default(false)
      .describe(
        "MFA obligatoire pour l'accès admin. Défaut false : l'enforcement MFA n'est PAS encore câblé (à venir, P6) — un défaut true mentirait (Studio l'afficherait « requis » sans aucun effet). La déclaration des authenticators de la zone admin vit dans l'aire data plane (portée par le framework), pas ici : studioSchema ne durcit que l'EXPOSITION réseau.",
      ),
    auditAllActions: z
      .boolean()
      .default(true)
      .meta({
        reserved: true,
        description:
          "INERTE — l'audit des mutations admin est posé point par point par " +
          "`SecurityAdminApi` (certaines mutations émettent, pas toutes) ; ce " +
          "drapeau ne pilote aucune couverture globale.",
      }),
  })
  .describe(
    "Sécurité de la console Studio — durcissement exposition publique.",
  );

// Page de connexion servie par le framework (ADR-0015). Le contrôleur vit dans
// @nodefony/framework et lit cette section par `authFlow.describeLoginPage()`.
const loginPageSchema = z
  .strictObject({
    enabled: z
      .boolean()
      .default(true)
      .describe(
        "Sert la page de connexion par défaut. false = l'application sert la sienne au même chemin (`useNodefonyLogin`) : les redirections continuent d'y mener.",
      ),
    path: z
      .string()
      .default(LOGIN_PAGE_PATH)
      .refine(
        // `p.length` d'abord : le vide s'égalerait au repli vide.
        (p) => p.length > 0 && safeRedirectPath(p, "") === p && !/[?#]/.test(p),
        "chemin local attendu, sans requête ni fragment (`/login`)",
      )
      .describe(
        "Chemin de la page de connexion. La redirection d'échec d'un fournisseur et le retour après déconnexion fédérée le suivent, sauf s'ils sont réglés.",
      ),
    title: z
      .string()
      .min(1)
      .optional()
      .describe("Titre de la page. Omis = titre par défaut."),
    logo: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Adresse du logo affiché (chemin servi par l'application ou URL). Omis = logo Nodefony.",
      ),
    template: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Chemin d'un gabarit `.eta` de l'application qui REMPLACE celui du framework. Dernier recours : `stylesheet` (variables `--nf-login-*`), `layout` et les textes (`heading`, `subtitle`, `hero`) suffisent à l'habillage, et survivent aux évolutions du balisage — un gabarit copié, non.",
      ),
    stylesheet: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Adresse d'une feuille de l'application chargée APRÈS celle du framework : elle redéfinit les variables `--nf-login-*` (couleurs, rayons, `--nf-login-hero-image` pour la photo du panneau). Chemin servi par l'application de préférence — une URL d'un autre site doit être autorisée par la CSP (`style-src`).",
      ),
    heading: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Titre de la carte et de l'onglet. Omis = « Se connecter ». Le nom de l'application, lui, vient de `title`.",
      ),
    subtitle: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Ligne sous le titre. Omis = phrase déduite des moyens proposés (identifiant local, compte de l'organisation, ou les deux).",
      ),
    providersFirst: z
      .boolean()
      .default(true)
      .describe(
        "Les boutons des fournisseurs passent AVANT le formulaire identifiant et mot de passe. false = le formulaire d'abord. Sans fournisseur proposé, sans effet.",
      ),
    hero: z
      .union([
        z.literal(false),
        z.strictObject({
          heading: z.string().min(1).describe("Accroche du panneau."),
          text: z
            .string()
            .min(1)
            .optional()
            .describe("Phrase sous l'accroche."),
        }),
      ])
      .optional()
      .describe(
        "Panneau d'illustration de la mise en page `split`. Omis = vitrine Nodefony. `{ heading, text }` = votre texte à la place. false = la marque seule, sur l'image du panneau. L'image se règle dans `stylesheet` (`--nf-login-hero-image`), jamais ici.",
      ),
    footer: z
      .boolean()
      .default(true)
      .describe(
        "Pied de page : protections de la session (cookie HttpOnly, anti-CSRF, CSP) et mention « Propulsé par Nodefony ». false = retiré.",
      ),
    password: z
      .boolean()
      .default(true)
      .describe(
        "Propose le formulaire identifiant et mot de passe. false = connexion par fournisseur seulement (SSO).",
      ),
    skin: z
      .enum(LOGIN_PAGE_SKINS)
      .default(DEFAULT_LOGIN_PAGE_SKIN)
      .describe(
        "Habillage : `frontispiece` (défaut), `ledger`, `horizon`, `console`, `blueprint`, `dots`, `minimal`, `enterprise`, `photo-card`. Une feuille du framework chargée avant `stylesheet` ; aucune ne fournit de photo — elle vient de `stylesheet` (`--nf-login-hero-image`). En développement, `?skin=` et `?layout=` en donnent un aperçu.",
      ),
    layout: z
      .enum(LOGIN_PAGE_LAYOUTS)
      .optional()
      .describe(
        "Mise en page : `split` (illustration et formulaire côte à côte), `card` (panneau centré), `bare` (formulaire seul). Omis = celle pour laquelle l'habillage est dessiné.",
      ),
    previewPicker: z
      .boolean()
      .default(false)
      .describe(
        "En DÉVELOPPEMENT seulement : un sélecteur d'habillage et de mise en page sur la page, qui recharge avec `?skin=` et `?layout=`. Sans effet en production, où ces paramètres sont ignorés. Pour choisir son habillage à l'écran, pas pour le livrer.",
      ),
    previewHook: z
      .string()
      .regex(
        /^\/(?![/\\])/u,
        "chemin de l'application attendu (« /… »), jamais une autre origine",
      )
      .optional()
      .describe(
        "Avec `previewPicker`, en DÉVELOPPEMENT : chemin de l'application appelé en POST (`{ skin, layout }`, même origine) AVANT chaque rechargement de l'aperçu. Pour qu'un tiers suive l'habillage choisi — le thème d'un Keycloak de développement (`applyKeycloakLoginTheme`). Un échec n'empêche pas le rechargement.",
      ),
  })
  .describe(
    "Page de connexion servie par le framework, sans front (ADR-0015).",
  );

// Configuration d'UN fournisseur OAuth/OIDC (Google, GitHub, Microsoft...). Les
// secrets (clientId/clientSecret) sont fournis par l'app depuis son `env.ts` —
// JAMAIS loggés (le service ne journalise que les NOMS de fournisseurs).
const oauthProviderSchema = z
  .strictObject({
    clientId: z
      .string()
      .min(1)
      .describe("Identifiant client OAuth délivré par le fournisseur."),
    clientSecret: z
      .string()
      .min(1)
      .describe("Secret client OAuth — SECRET, fourni par env, jamais loggé."),
    clientAuthMethod: z
      .enum(["client_secret_basic", "client_secret_post"])
      .optional()
      .describe(
        "Comment le client s'authentifie au point de jeton (RFC 6749 §2.3). OMIS = " +
          "`client_secret_basic`, ce que la RFC demande de préférer et ce que la " +
          "plupart des serveurs annoncent par défaut. Poser `client_secret_post` " +
          "quand le serveur l'EXIGE — il le publie dans ses métadonnées " +
          "(`token_endpoint_auth_methods_supported`). La méthode `none` (client " +
          "public) n'est pas offerte ici : ce schéma exige un secret non vide.",
      ),
    redirectUri: z
      .string()
      .min(1)
      .describe(
        "URL de callback EXACTE (RFC 9700 : exact string matching) enregistrée chez le fournisseur — doit pointer sur .../oauth2/<provider>/callback.",
      ),
    issuer: z
      .string()
      .optional()
      .describe(
        "Émetteur OIDC self-hosted (Keycloak : URL du realm, ex. https://kc.example/realms/app). REQUIS pour keycloak ; ignoré par les fournisseurs à endpoints fixes (Google/GitHub).",
      ),
    discoveryUrl: discoveryUrlSchema,
    scopes: z
      .array(z.string())
      .default([])
      .describe(
        "Scopes demandés. Vide = défauts du fournisseur (Google: openid/profile/email ; GitHub: read:user/user:email).",
      ),
    // Surcharges PAR FOURNISSEUR (absent = valeur globale oauth2.*). Permet à
    // plusieurs fournisseurs de coexister sans se marcher dessus : un provider de
    // TEST garde son redirect/roles, un provider réel pointe vers la console admin.
    successRedirect: z
      .string()
      .optional()
      .describe(
        "Redirection succès — surcharge le global pour CE fournisseur.",
      ),
    failureRedirect: z
      .string()
      .optional()
      .describe("Redirection échec — surcharge le global pour CE fournisseur."),
    postLogoutRedirectUri: z
      .url()
      .optional()
      .describe(
        "Adresse ABSOLUE où le fournisseur renvoie le navigateur après la " +
          "déconnexion (`post_logout_redirect_uri`, OpenID Connect " +
          "RP-Initiated Logout) — doit être enregistrée chez lui. OMIS = " +
          "l'écran d'échec (`failureRedirect`, la page de connexion) résolu " +
          "contre `redirectUri`. Sans effet pour un fournisseur qui ne publie " +
          "pas de point de déconnexion.",
      ),
    defaultRoles: z
      .array(z.string())
      .optional()
      .describe(
        "Rôles du Shadow User à la création — surcharge le global pour CE fournisseur.",
      ),
    roleMapping: z
      .record(z.string().min(1), z.string().min(1))
      .optional()
      .describe(
        "Rôles du FOURNISSEUR traduits en rôles de l'application, recalculés à " +
          'chaque connexion ET à chaque jeton présenté à l\'API : `{ "app-admin": ' +
          '"ROLE_ADMIN" }`. Un rôle du fournisseur absent de la table est ignoré, ' +
          "jamais recopié. Les rôles donnés à la main sont conservés. OMIS = les " +
          "rôles restent entièrement locaux (posés à la création, puis la base " +
          "fait foi). Un rôle `ROLE_NODEFONY_*` refuse le démarrage, sauf " +
          "`allowPlatformRoles`.",
      ),
    audiences: z
      .array(z.string().min(1))
      .optional()
      .describe(
        "Ressources pour lesquelles CE fournisseur émet des jetons à " +
          "l'application — la mention « valable pour » (`aud`) qu'il doit " +
          "imprimer. Chaque entrée est la `resource` d'une zone `external-jwt`. " +
          "Lue par `security:keycloak:realm`, qui en écrit les mappers " +
          "d'audience ; sans effet sur la vérification, que la `resource` de la " +
          "zone porte seule. OMIS = la `resource` de TOUTES les zones " +
          "`external-jwt`. À écrire dès qu'une zone existe pour REFUSER les " +
          "jetons de ce fournisseur : la déduire ferait imprimer son adresse.",
      ),
    allowPlatformRoles: z
      .boolean()
      .default(false)
      .describe(
        "Autorise `roleMapping` à accorder des rôles de PLATEFORME " +
          "(`ROLE_NODEFONY_*` : console d'administration, génération de code, " +
          "secrets). OMIS = refusé au démarrage. L'ouvrir fait de " +
          "l'administrateur de l'annuaire un administrateur de l'instance, et " +
          "d'un annuaire compromis une prise de contrôle complète — rappelé à " +
          "chaque démarrage, en avertissement en production, en information " +
          "ailleurs.",
      ),
    rolesSource: z
      .array(z.enum(["client", "realm", "groups"]))
      .min(1)
      .optional()
      .describe(
        "Où lire les rôles du fournisseur pour `roleMapping`. `client` (défaut) : " +
          "les rôles du client de CETTE application (`resource_access.<clientId>." +
          "roles`, Keycloak). `realm` : les rôles du realm (`realm_access.roles`). " +
          "`groups` : le claim `groups` (mapper de groupes à poser chez le " +
          "fournisseur). Sans `roleMapping`, sans effet.",
      ),
    label: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Libellé du bouton sur l'écran de connexion. OMIS = dérivé du nom du " +
          "fournisseur (`keycloak` → « Keycloak », `oidc` → « OIDC », " +
          "`mon-idp` → « Mon Idp »). À poser quand la marque ne se devine pas " +
          "du nom de la clé (« Connexion agent », « Annuaire interne »).",
      ),
    icon: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Image du bouton sur l'écran de connexion (chemin servi par " +
          "l'application, ou URL autorisée par la CSP `img-src`). OMIS = " +
          "icône du framework : la marque pour `github`, une clé sinon.",
      ),
    admin: z
      .strictObject({
        username: z.string().min(1).describe("Identifiant administrateur."),
        password: z
          .string()
          .min(1)
          .describe("Mot de passe administrateur — SECRET, jamais loggé."),
      })
      .optional()
      .describe(
        "DÉVELOPPEMENT seulement — compte d'administration du serveur Keycloak " +
          "(realm `master`). Sert à poser le thème de connexion qui suit " +
          "`loginPage.skin` sur un realm EXISTANT (`security:keycloak:realm " +
          "--apply`, aperçu de `/login`), ce que le fichier d'import ne fait " +
          "pas. Refusé hors développement : ne le passer qu'en `ctx.isDev`.",
      ),
    hidden: z
      .boolean()
      .default(false)
      .describe(
        "Retire le bouton de l'écran de connexion SANS désactiver le " +
          "fournisseur : le flux `/authorize` reste ouvert et fonctionnel. " +
          "C'est la seule différence avec le fait de ne pas le configurer. " +
          "Deux usages : une FIXTURE de développement qui pointe vers un " +
          "serveur fictif (bouton mort), et un fournisseur réservé à un " +
          "point d'entrée particulier (lien direct, sous-domaine) plutôt " +
          "qu'offert à tout visiteur.",
      ),
  })
  // La garde lit DEUX clés (la table et l'ouverture) : elle se pose sur le
  // fournisseur entier, et nomme la clé fautive de la table.
  .superRefine((provider, ctx) => {
    if (provider.allowPlatformRoles) return;
    for (const [from, to] of Object.entries(provider.roleMapping ?? {})) {
      if (!isPlatformRole(to)) continue;
      ctx.addIssue({
        code: "custom",
        path: ["roleMapping", from],
        message:
          `« ${to} » est un rôle de PLATEFORME (${PLATFORM_ROLE_PREFIX}*) : ` +
          `un annuaire externe ne l'accorde pas sans \`allowPlatformRoles: ` +
          `true\` écrit sur ce fournisseur. Sinon, le donner à la main ` +
          `(\`security:user:add --admin\`, console d'administration) — il ` +
          `survit alors à chaque connexion.`,
      });
    }
  })
  .describe("Fournisseur OAuth/OIDC (secrets via env).");

// Social login OAuth 2.0. Authorization Code + PKCE (S256, RFC 7636,
// quand le fournisseur le supporte) + state anti-CSRF + iss anti-mix-up (RFC 9207).
// Le login social produit une SESSION BFF (pas de token exposé au navigateur).
const oauth2Schema = z
  .strictObject({
    enabled: z
      .boolean()
      .default(true)
      .describe(
        "Active le social login (les routes ne montent que si ≥1 provider).",
      ),
    defaultRoles: z
      .array(z.string())
      .default(["ROLE_USER"])
      .describe(
        "Rôles du Shadow User à la CRÉATION uniquement. Les rôles ne sont jamais réécrits ensuite, la base fait foi — sauf ceux qu'un fournisseur gère par sa `roleMapping`.",
      ),
    allowSignup: z
      .boolean()
      .default(true)
      .describe(
        "true = crée une ligne locale au 1er login (JIT, Shadow User). false = un compte préexistant lié est requis (fail-closed).",
      ),
    successRedirect: z
      .string()
      .default("/")
      .describe("Redirection après login réussi."),
    failureRedirect: z
      .string()
      .optional()
      .describe(
        "Redirection après échec (state invalide, refus utilisateur...). Omis = la page de connexion (`loginPage.path`).",
      ),
    providers: z
      .record(z.string(), oauthProviderSchema)
      .default({})
      .describe(
        "Fournisseurs activés par nom (doit correspondre au registre : builtins google/keycloak/oidc/github ; tout autre serveur OpenID Connect en enregistrant une fabrique, décrit par son seul émetteur).",
      ),
  })
  .describe("Social login OAuth 2.0 — Authorization Code + PKCE, session BFF.");

/**
 * Qui peut OBTENIR un scope d'application — appliqué par CHAQUE émetteur de
 * l'application (jeton d'accès, clé API), jamais par une zone : un jeton ne
 * sait pas quelle zone le lira, et `security:mcp:token` signe sans requête.
 */
const grantableScopesSchema = z
  .record(
    z.string(),
    z
      .array(z.string().min(1))
      .min(
        1,
        "au moins un rôle — pour n'accorder ce scope à personne, ne pas l'exposer",
      ),
  )
  // Jugé sur le DICTIONNAIRE, pas sur sa clé : Zod remplace le message d'une
  // clé refusée par « Invalid key in record », qui ne dit pas pourquoi.
  .superRefine((grants, ctx) => {
    for (const key of Object.keys(grants)) {
      const problem = scopeGrantKeyProblem(key);
      if (problem !== null) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: `« ${key} » ${problem}`,
        });
      }
    }
  })
  .default({})
  .describe(
    'Qui peut OBTENIR un scope d\'application. Clé : un scope exact (`vitrine:write`) ou une famille (`shop:*`) ; valeur : les rôles dont UN suffit, hiérarchie de rôles comprise. Une clé exacte l\'emporte sur une famille, la famille la plus longue sur une plus courte. Un scope qu\'aucune clé ne couvre reste accordé à tout compte connecté. Appliqué par chaque émetteur de CETTE application : un jeton d\'accès est émis sans les scopes refusés (RFC 6749 §3.3, nommés au journal), une clé API demandée avec l\'un d\'eux est refusée (403). Ne borne PAS les jetons d\'un émetteur tiers (Keycloak…), qui signe selon sa propre politique. `admin:read`, `admin:write` et `admin:*` sont refusés au démarrage : réservés au framework. Un module peut compléter cette section par `module-security` ; un préfixe = un propriétaire, car la fusion de configuration fusionne les listes case par case (`["A","B"]` surchargé par `["C"]` donne `["C","B"]`).',
  );

/**
 * Règle d'autorisation d'un **namespace de canaux WebSocket** (subscribe/inbound)
 * par préfixe. Contraintes cumulatives ; un champ absent = pas de contrainte sur
 * cet axe. Étend OU surcharge les défauts système (placée AVANT eux à l'évaluation).
 */
const realtimeChannelRuleSchema = z
  .strictObject({
    pattern: z
      .string()
      .describe(
        "Préfixe de canal (match `startsWith`) : ex. 'nodefony:orm:' couvre nodefony:orm:health/nodefony:orm:flow, 'net:' couvre net:health. Placé AVANT les défauts système → permet de surcharger un namespace réservé (le durcir, le re-cibler sur un autre rôle — jamais l'ouvrir à l'anonyme) ou d'ouvrir à l'application un canal à suffixe :health/:stats.",
      ),
    authenticated: z
      .boolean()
      .optional()
      .describe("Exige une connexion authentifiée (token non anonyme)."),
    roles: z
      .array(z.string())
      .optional()
      .describe("Un de ces rôles suffit (évalué AVEC la hiérarchie de rôles)."),
    scopes: z
      .array(z.string())
      .optional()
      .describe(
        "Un de ces scopes suffit (axe API : JWT/clé API ; une session BFF n'en porte pas).",
      ),
  })
  .describe("Politique d'autorisation d'un namespace de canaux WS.");

export const securityConfigSchema = z.strictObject({
  // Défaut NON VIDE : un encodeur `default` argon2id (OWASP/RFC 9106). Le pont
  // config.encoders (firewall.#provisionSharedServices) pose `passwordEncoder` au
  // container UNIQUEMENT à partir de ces specs — un défaut `{}` laissait l'auth
  // MORTE dès qu'une app ne configurait pas d'encodeur (régression : les encoders
  // du banc vivaient dans le module `test` dev-only → absents en production/cluster,
  // provisionUsers throw au boot). Une app ajoute ses entrées (legacy bcrypt pour la
  // migration au login…) ; le premier reste le principal.
  encoders: z
    .record(z.string(), encoderSchema)
    .default(() => ({ default: encoderSchema.parse({ type: "argon2id" }) }))
    .describe(
      "Chaîne d'encodeurs de mot de passe. 1re entrée = principal (hash à la création), suivantes = legacy en lecture seule (migration au login). Défaut : un argon2id sûr — le firewall en dérive le service `passwordEncoder`.",
    ),
  roleHierarchy: z
    .record(z.string(), z.array(z.string()))
    .default({})
    .describe("Hiérarchie de rôles (ROLE_ADMIN: ['ROLE_USER'])."),
  grantableScopes: grantableScopesSchema,
  areas: z
    .record(z.string(), areaSchema)
    .default({})
    .describe("Zones sécurisées (firewall) par nom."),
  realtimeChannels: z
    .array(realtimeChannelRuleSchema)
    .default([])
    .describe(
      "Politiques d'autorisation par préfixe sur le temps réel. Couvre les canaux WS (subscribe/inbound) **ET les actions RPC** : le nom de méthode d'une frame entrante est soumis aux mêmes règles de préfixe — une règle `admin:` garde donc aussi l'action `admin:purge`. Étend/surcharge les défauts système (espace nodefony: + suffixes :health/:stats dans TOUT espace de noms = ROLE_NODEFONY_ADMIN, l'échelle PLATEFORME : ces canaux exposent l'état du processus, pas celui d'une application). Ce qui n'est couvert par aucune règle reste libre, sauf gating `@RealtimeChannel` côté controller.",
    ),
  // Section omise → défauts internes appliqués (parse d'un objet vide).
  cors: corsSchema.default(() => corsSchema.parse({})),
  csrf: csrfSchema.default(() => csrfSchema.parse({})),
  headers: headersSchema.default(() => headersSchema.parse({})),
  rateLimit: rateLimitSchema.default(() => rateLimitSchema.parse({})),
  jwt: jwtSchema.default(() => jwtSchema.parse({})),
  tokenStore: tokenStoreSchema.default(() => tokenStoreSchema.parse({})),
  passkeys: passkeysSchema.default(() => passkeysSchema.parse({})),
  totp: totpSchema.default(() => totpSchema.parse({})),
  resourceServer: resourceServerSchema.default(() =>
    resourceServerSchema.parse({}),
  ),
  tokenExchange: tokenExchangeSchema
    .default(() => tokenExchangeSchema.parse({}))
    .meta({
      reserved: true,
      description:
        "RÉSERVÉ — Token Exchange RFC 8693 (délégation agents/MCP). Slot P12, aucun champ encore lu par le runtime.",
    }),
  oauth2: oauth2Schema.default(() => oauth2Schema.parse({})),
  loginPage: loginPageSchema.default(() => loginPageSchema.parse({})),
  allowInsecureCredentials: z
    .boolean()
    .default(false)
    .describe(
      "Laisse passer, en production, un mot de passe ou un code de second facteur reçu en clair (HTTP). false (défaut) : refus 403 AVANT toute vérification, sur toutes les portes — formulaire de session, second facteur, Basic, émission de jeton. Le refus se décide sur le scheme EFFECTIF : derrière un proxy qui termine TLS, déclarer ce proxy de confiance (`trustProxy` de @nodefony/http) suffit, et c'est la bonne réponse — pas cette clé. Ne la passer à true que pour un réseau où le clair est un choix assumé (maillage chiffré au niveau inférieur). Hors production, sans effet.",
    ),
  apiKeys: apiKeysSchema.default(() => apiKeysSchema.parse({})),
  webhooks: webhooksSchema.default(() => webhooksSchema.parse({})),
  audit: auditSchema.default(() => auditSchema.parse({})),
  studio: studioSchema
    .default(() => studioSchema.parse({}))
    .meta({
      reserved: true,
      description:
        "RÉSERVÉ — durcissement de l'exposition réseau de la console Studio. Section entière non câblée (l'enforcement viendra avec Studio, P14) : aucun champ n'est lu par le runtime aujourd'hui.",
    }),
});

/** Entrée du builder (champs avec défaut optionnels). */
export type ISecurityConfigInput = z.input<typeof securityConfigSchema>;
/** Config normalisée et gelée (sortie du builder, lue par le firewall). */
export type ISecurityConfig = z.output<typeof securityConfigSchema>;
/** Config d'une zone normalisée. */
export type ISecurityAreaConfig = z.output<typeof areaSchema>;

/**
 * Défauts du module, matérialisés depuis le schéma (source unique — tous les
 * `.default()` : Zero Trust, CORS strict, Studio OFF). Toujours valides par
 * construction ; passés au `super(..., config)` du Module class.
 */
const config: ISecurityConfig = securityConfigSchema.parse({});

export default config;
