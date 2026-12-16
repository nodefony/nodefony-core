import { z } from "zod";
import { overlayField } from "nodefony";
import { normalizePrefix, proxyMountProblems } from "../src/proxy/rules";
import {
  GRPC_DEFAULT_MAX_MESSAGE_BYTES,
  GRPC_MAX_MESSAGE_BYTES,
} from "../src/grpc/limits";

/**
 * @nodefony/http — CONFIGURATION DU MODULE (schéma Zod = source unique).
 *
 * ⭐ TL;DR : CE SCHÉMA EST LA CONFIG. Chaque `.default(...)` = la valeur d'usine ;
 * changer un défaut du module = ÉDITER ICI (et nulle part ailleurs). L'app, elle,
 * surcharge via `use("@nodefony/...", { … })` dans SON `nodefony.config.ts`.
 *
 * RÈGLE D'OR (ADR-0006) : ce fichier porte le **schéma Zod commenté** (type +
 * validation + défaut + doc) ET matérialise les défauts via `parse({})`. Aucune
 * valeur n'est re-tapée ailleurs. Le builder (`defineModuleConfig.ts` →
 * `defineHttpConfig`) et les types (`interfaces/IHttpConfig.ts`) importent le
 * schéma D'ICI (nœud bas : ce fichier n'importe que `zod` → pas de cycle).
 *
 * La config est validée au boot du Module class (hook `onKernelRegister`, via le
 * builder {@link import("./defineModuleConfig").defineHttpConfig}) → plante
 * propre avec messages clairs si la config est invalide, plutôt qu'un
 * `undefined.x` silencieux en runtime.
 *
 * ## `strict` (refus) vs `loose` (passthrough) — décision de design
 *
 * Deux formes, et **jamais `z.object`** — dont le comportement par défaut
 * (RETIRER en silence les clés inconnues) est le seul des trois qu'on ne veuille
 * nulle part. `use("@nodefony/http", { trustProxi: true })` était accepté, la
 * clé disparaissait, l'application démarrait avec le DÉFAUT et personne n'était
 * prévenu : celui qui croyait armer la confiance de proxy ne l'avait pas armée.
 *
 * - **`z.strictObject`** pour les sections **100 % consommées par notre code**
 *   (`securityHeaders`, `certificates`, `session`, `upload`, `rateLimit`, et la
 *   RACINE — c'est elle qui porte `trustProxy`) : une clé inconnue INTERROMPT le
 *   boot en la nommant. Le typage (registre `NodefonyModuleConfig`) attrape la
 *   faute de frappe à la COMPILATION ; ceci l'attrape au DÉMARRAGE, pour tout ce
 *   qui contourne le compilateur — une config lue d'un fichier, un `as never`,
 *   un override d'environnement (`NF__HTTP__…`).
 * - **`z.looseObject`** pour les sections **transmises telles quelles à une lib
 *   tierce** (node:http/https/http2, `ws`, `qs`, `serve-static`) : y refuser une
 *   clé interdirait une option lib légitime non listée ici (ex.
 *   `http: { insecureHTTPParser: true }`). C'est leur raison d'être, pas un
 *   relâchement.
 *
 * Le refus passe par `parseModuleConfig` (cœur), qui lève une
 * **`BootConfigurationError`** — et pas une `Error` ordinaire, que le kernel
 * absorberait en développement (fail-soft), c'est-à-dire exactement là où la
 * faute vient d'être écrite.
 *
 * ## Métadonnées de champ (`.meta()` natif zod)
 *
 * Certains champs portent des flags Nodefony (`reserved`, `runtimeMutable`,
 * `kernelDerived`, `secret` — cf `IConfigFieldMeta` du core) via le `.meta()`
 * NATIF de zod → recopiés par `z.toJSONSchema()` pour Studio / la doc / un
 * futur reload-à-chaud. ⚠️ `.meta()` TOUJOURS EN DERNIER dans la chaîne
 * (chaque méthode zod clone l'instance → un `.default()` APRÈS `.meta()`
 * perdrait la métadonnée).
 *
 * ## Pureté
 *
 * Ce schéma reste PUR (pas de `Nodefony.getKernel()` ni `process.env`) → sa
 * sortie est déterministe et sérialisable en JSON Schema (`httpConfigJsonSchema`
 * dans `defineModuleConfig.ts`). Les défauts dérivés du kernel
 * (`upload.uploadDir` ← `kernel.tmpDir`, `certificates.selfSigned.attrs` ←
 * `kernel.domain`/`projectName`) sont injectés APRÈS le parse, dans le builder
 * (kernel disponible à `onKernelRegister`).
 *
 * ⚠️ Piège Zod 4 : un `.default({})` plat NE ré-applique PAS les sous-défauts du
 * sous-schéma. Pattern obligatoire : extraire chaque sous-schéma en const +
 * `.default(() => sub.parse({}))` (le callback force la ré-évaluation).
 *
 * SURCHARGE PAR L'APPLICATION (fusion récursive) :
 *
 *   // nodefony.config.ts
 *   use("@nodefony/http", {
 *     session: { name: "myapp", store: "drizzle" },
 *     statics: { assets: { path: "public/assets" } },
 *   })
 *
 * NB : le format de log par requête (`pretty`/`json`/`default`) se configure au
 * niveau KERNEL (`log.requestFormat`), pas ici — voir
 * `HttpKernel.applyRequestLoggerFromConfig()`.
 */

// ───────────────────────── securityHeaders (strict) ─────────────────────────

const strictTransportSecuritySchema = z
  .strictObject({
    maxAge: z
      .number()
      .int()
      .nonnegative()
      .default(31_536_000)
      .meta({
        runtimeMutable: true,
        description:
          "Durée (s) pendant laquelle le navigateur force HTTPS. Défaut 1 an " +
          "(recommandation OWASP). Posé uniquement sur réponses HTTPS/HTTP2. " +
          "Éditable à chaud (recompute HttpKernel → en-tête HSTS recalculé).",
      }),
    includeSubDomains: z
      .boolean()
      .default(true)
      .meta({
        runtimeMutable: true,
        description:
          "Étend le HSTS à tous les sous-domaines. Défaut true (OWASP). " +
          "Éditable à chaud (recompute HttpKernel).",
      }),
    preload: z
      .boolean()
      .default(false)
      .meta({
        runtimeMutable: true,
        description:
          "Inscrit le domaine à la HSTS preload list — ENGAGEMENT IRRÉVERSIBLE. " +
          "Ne pas activer sans avoir lu https://hstspreload.org/#removal. " +
          "Éditable à chaud (effet immédiat sur l'en-tête, mais l'inscription " +
          "preload réelle est externe et irréversible).",
      }),
  })
  .describe(
    "HSTS (RFC 6797). Mettre la section à `null` pour ne pas émettre le header.",
  );

const securityHeadersSchema = z
  .strictObject({
    contentTypeOptions: z
      .string()
      .nullable()
      .default("nosniff")
      .meta({
        runtimeMutable: true,
        description:
          "X-Content-Type-Options — bloque le MIME-sniffing. Valeur RFC " +
          "`nosniff` (seule reconnue). `null` = header désactivé. Relu à chaque " +
          "requête (éditable à chaud via le recompute HttpKernel).",
      }),
    frameOptions: z
      .string()
      .nullable()
      .default("DENY")
      .meta({
        runtimeMutable: true,
        description:
          "Anti-clickjacking — pilote `X-Frame-Options` ET la directive CSP " +
          "`frame-ancestors` (posée par @nodefony/security) : `DENY` (défaut, " +
          "'none') | `SAMEORIGIN` ('self') | `null` (aucun des deux). " +
          "Encadrement par une origine tierce : `frame-ancestors <origine>` dans " +
          "`security.headers.csp`, qui l’emporte. Éditable à chaud.",
      }),
    strictTransportSecurity: strictTransportSecuritySchema
      .nullable()
      .default(() => strictTransportSecuritySchema.parse({}))
      .describe("HSTS — voir sous-schéma. `null` = header désactivé."),
  })
  .describe(
    "En-têtes de sécurité HTTP — defaults OWASP secure-by-default, posés en " +
      "amont du pipeline (couvre aussi les statics).",
  );

// ───────────────────────── upload (strict — mapping busboy) ──────────────────

const uploadSchema = z
  .strictObject({
    uploadDir: z
      .string()
      .default("")
      .meta({
        kernelDerived: true,
        description:
          "Répertoire de dépôt des fichiers uploadés. Vide (défaut) = résolu sur " +
          "`kernel.tmpDir` par le builder. Chemin relatif = relatif à la racine projet.",
      }),
    maxFileSize: z
      .number()
      .int()
      .positive()
      .default(524_288_000)
      .meta({
        runtimeMutable: true,
        description:
          "Taille max d'UN fichier (busboy `limits.fileSize`, octets). 500 MB. " +
          "Dépassement → 413. Réduire en production. Relu à chaque requête " +
          "(éditable à chaud — tester un 413 d'upload sans redémarrer).",
      }),
    maxTotalFileSize: z
      .number()
      .int()
      .positive()
      .default(524_288_000)
      .meta({
        runtimeMutable: true,
        description:
          "Taille CUMULÉE max de tous les fichiers d'une requête (octets, compteur " +
          "Nodefony — busboy n'a pas de cumul natif). Anti-saturation disque. → 413. " +
          "Relu à chaque requête (éditable à chaud).",
      }),
    maxFiles: z
      .number()
      .int()
      .nonnegative()
      .default(1000)
      .meta({
        runtimeMutable: true,
        description:
          "Nombre max de fichiers par requête (busboy `limits.files`) — anti-DoS. " +
          "Relu à chaque requête (éditable à chaud).",
      }),
    maxFields: z
      .number()
      .int()
      .nonnegative()
      .default(1000)
      .meta({
        runtimeMutable: true,
        description:
          "Nombre max de champs texte (busboy `limits.fields`) — anti-abus. " +
          "Relu à chaque requête (éditable à chaud).",
      }),
    maxFieldsSize: z
      .number()
      .int()
      .positive()
      .default(2_097_152)
      .meta({
        runtimeMutable: true,
        description:
          "Taille max d'UN champ texte (busboy `limits.fieldSize`, octets). 2 MB. " +
          "Relu à chaque requête (éditable à chaud).",
      }),
    hashAlgorithm: z
      .union([z.literal(false), z.enum(["sha256", "sha1", "md5"])])
      .default(false)
      .describe(
        "Hash calculé pendant le stream du fichier (intégrité). `false` (défaut, " +
          "0 coût CPU) | `sha256` | `sha1` | `md5`.",
      ),
    encoding: z
      .string()
      .default("utf-8")
      .describe("Encodage par défaut des champs texte (busboy `defCharset`)."),
  })
  .describe(
    "Sous-système d'upload busboy (streaming pur — fichiers écrits au fil de " +
      "l'eau, jamais bufferisés en RAM).",
  );

// ───────────────────────── queryString (loose → qs) ─────────────────────────

const queryStringSchema = z
  .looseObject({
    parameterLimit: z
      .number()
      .int()
      .positive()
      .default(1000)
      .describe("Nombre max de paramètres acceptés (qs `parameterLimit`)."),
    delimiter: z
      .string()
      .default("&")
      .describe("Séparateur de paramètres. `&` = standard HTTP."),
    ignoreQueryPrefix: z
      .boolean()
      .default(true)
      .describe(
        "Ignore le `?` initial avant parsing (qs `ignoreQueryPrefix`).",
      ),
  })
  .describe(
    "Parseur de query string `qs`. Loose : toute option `qs` supplémentaire " +
      "(depth, arrayLimit, allowDots…) est transmise telle quelle.",
  );

// ───────────────────────── serveurs http / https (loose) ────────────────────

const httpServerSchema = z
  .looseObject({
    maxHeadersCount: z
      .number()
      .int()
      .nonnegative()
      .default(2000)
      .describe("Nombre max d'en-têtes par requête — anti header flooding."),
    keepAliveTimeout: z
      .number()
      .int()
      .nonnegative()
      .default(5000)
      .describe(
        "Délai keep-alive (ms) entre deux requêtes sur la même socket TCP.",
      ),
    timeout: z
      .number()
      .int()
      .nonnegative()
      .default(30_000)
      .describe(
        "Timeout global de la socket (ms). 0 = désactivé. Aligné sur " +
          "responseTimeout : node arme ce timer à la connexion, et le framework " +
          "ne ré-arme que si la valeur diffère (`socket.timeout !== ms`) — " +
          "l'alignement économise 1 setTimeout par requête sans changer le " +
          "comportement effectif (l'arm framework 30 s dominait déjà).",
      ),
    requestTimeout: z
      .number()
      .int()
      .nonnegative()
      .default(30_000)
      .describe(
        "Timeout de réception requête complète (ms) — anti slow-loris. HTTP/1.1 : " +
          "borne native de Node ; HTTP/2 : borne du framework (corps lu par le " +
          "pipeline), 408 puis flux fermé. 0 désactive.",
      ),
    responseTimeout: z
      .number()
      .int()
      .nonnegative()
      .default(30_000)
      .describe(
        "Délai d'inactivité d'une action (ms) : au-delà, 503 et `ctx.signal` " +
          "annulé. Une route le règle pour elle-même (option `responseTimeout`).",
      ),
    shutdownTimeout: z
      .number()
      .int()
      .nonnegative()
      .default(5000)
      .describe(
        "Drain graceful au shutdown (ms) : délai laissé aux requêtes in-flight " +
          "avant destruction forcée des sockets (SIGTERM/docker stop). Doit " +
          "rester < grace period de l'orchestrateur (30 s k8s, 10 s Docker).",
      ),
    headers: z
      .record(z.string(), z.string())
      .nullable()
      .default(null)
      .describe("En-têtes ajoutés à toutes les réponses. `null` = aucun."),
  })
  .describe(
    "Serveur HTTP (node:http, port 5151). Loose : toute option `net.Server`/" +
      "`http.Server` supplémentaire (insecureHTTPParser, maxRequestsPerSocket…) " +
      "est transmise.",
  );

const httpsServerSchema = httpServerSchema
  .extend({
    rejectUnauthorized: z
      .boolean()
      .default(false)
      .describe(
        "Rejette les certificats TLS non valides (auto-signés inclus). false en " +
          "dev (certs auto-signés), TOUJOURS true en production.",
      ),
  })
  .describe(
    "Serveur HTTPS (node:https + HTTP/2, port 5152). Loose : options TLS " +
      "(ciphers, minVersion…) transmises.",
  );

// ───────────────────────── http2 / http3 (loose) ────────────────────────────

const http2Schema = z
  .strictObject({
    maxConcurrentStreams: z
      .number()
      .int()
      .positive()
      .default(100)
      .describe(
        "Flux concurrents max par session HTTP/2 — défense CVE-2023-44487 " +
          "(Rapid Reset). Envoyé dans les SETTINGS.",
      ),
    maxSessionMemory: z
      .number()
      .int()
      .positive()
      .default(10)
      .describe(
        "Mémoire max (Mo) par session HTTP/2 — borne l'amplification mémoire.",
      ),
    maxConnectionAge: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Âge maximal (ms) d'une connexion HTTP/2, ± 10 % d'aléa par connexion : " +
          "GOAWAY `NO_ERROR` « max_age » en deux temps, les flux en cours vont à " +
          "leur terme, les suivants partent sur une connexion neuve (gRPC A9). " +
          "Absent : jamais. Derrière un répartiteur L4 ou un autoscaler, l'armer " +
          "— sans lui, un client déjà connecté ne voit jamais un pod ajouté.",
      ),
    maxConnectionAgeGrace: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        "Délai (ms) accordé aux flux en cours après le GOAWAY d'âge : à son terme, " +
          "les flux longs reçoivent leur fin (gRPC 14, SSE fermé), puis la " +
          "connexion est détruite. Absent : sans borne (gRPC A9) — un abonnement " +
          "long garde alors la connexion à son pod.",
      ),
    keepaliveInterval: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Silence (ms) du pair après lequel le serveur envoie un PING HTTP/2 " +
          "(RFC 9113 §6.7) — avec ou sans flux ouvert (gRPC A9). Absent : aucun " +
          "PING. Détecte le pair mort derrière un abonnement muet, que le délai " +
          "d'inactivité ne voit pas. Le choisir sous `timeout` du serveur : " +
          "après le GOAWAY d'une session (inactivité ou âge), Node refuse tout " +
          "PING, et seul `maxConnectionAgeGrace` borne alors la connexion.",
      ),
    keepaliveTimeout: z
      .number()
      .int()
      .positive()
      .default(20_000)
      .describe(
        "Attente (ms) d'un octet du pair après un PING de keepalive ; au-delà, la " +
          "connexion est détruite. Lu seulement si `keepaliveInterval` est posé.",
      ),
    minPingInterval: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Écart minimal (ms) toléré entre deux PING reçus sans réponse du serveur " +
          "entre eux ; plus serré, c'est une faute (gRPC A8 « ping strike »). " +
          "Absent : aucune police des PING reçus (nghttp2 garde sa borne de file).",
      ),
    maxPingStrikes: z
      .number()
      .int()
      .nonnegative()
      .default(2)
      .describe(
        "Fautes tolérées avant GOAWAY `ENHANCE_YOUR_CALM` « too_many_pings » et " +
          "fermeture immédiate (gRPC A8). Lu seulement si `minPingInterval` est posé.",
      ),
  })
  .describe(
    "Serveur HTTP/2 (TLS sur le port HTTPS avec allowHTTP1, et h2c). Strict : " +
      "chaque clé est lue par Nodefony, aucune n'est transmise telle quelle à Node.",
  );

const http3Schema = z.looseObject({});

// ───────────────────────── certificates (strict) ────────────────────────────

const selfSignedAttrSchema = z
  .looseObject({
    name: z.string().optional(),
    value: z.string().optional(),
    shortName: z.string().optional(),
    type: z.string().optional(),
  })
  .describe(
    "Attribut du sujet/émetteur : `name` (commonName…), `shortName` (CN…) ou `type` (OID), et `value`.",
  );

const selfSignedSchema = z
  .strictObject({
    size: z
      .number()
      .int()
      .positive()
      .default(2048)
      .describe(
        "Taille de la clé RSA (bits). 2048 minimum, 4096 recommandé en prod.",
      ),
    hash: z
      .enum(["sha256", "sha384", "sha512"])
      .default("sha256")
      .describe(
        "Algorithme de hachage de la signature. SHA-1 INTERDIT (collision " +
          "SHAttered 2017 ; CA/Browser Forum depuis 2016).",
      ),
    validityDays: z
      .number()
      .int()
      .positive()
      .default(365)
      .describe(
        "Durée de validité du certificat (jours). ≤ 398 recommandé (CA/B Forum).",
      ),
    backdateMinutes: z
      .number()
      .int()
      .min(0)
      .default(5)
      .describe(
        "Recul de notBefore (minutes) — tolère le décalage d'horloge du client " +
          "(évite « certificate not yet valid »).",
      ),
    attrs: z
      .array(selfSignedAttrSchema)
      .default([])
      .meta({
        kernelDerived: true,
        description:
          "Attributs du certificat (commonName, organizationName…). Vide (défaut) " +
          "= dérivés du kernel par le builder (commonName ← domain).",
      }),
  })
  .describe(
    "Génération du certificat AUTO-SIGNÉ (node:crypto — aucun binaire externe " +
      "ni dépendance tierce). Ces réglages ne valent QUE pour la " +
      "stratégie `selfsigned` : sous `mkcert` (défaut en développement) ils sont " +
      "ignorés — mkcert ne reçoit que les noms d'hôtes — et sous " +
      '`strategy: "explicit"` le certificat est fourni, donc rien n\'est généré.',
  );

const sanSchema = z
  .strictObject({
    dns: z
      .array(z.string())
      .default([])
      .meta({
        kernelDerived: true,
        description:
          "Noms DNS du Subject Alternative Name (RFC 5280 §4.2.1.6). Vide = " +
          "dérivé du kernel (localhost + domain).",
      }),
    ip: z
      .array(z.string())
      .default([])
      .describe("Adresses IP du SAN. Vide = dérivé (127.0.0.1, ::1)."),
  })
  .describe(
    "Subject Alternative Name explicite. Vide = dérivé (localhost + domaine " +
      "kernel). Chrome ignore le commonName ; le SAN seul fait foi (RFC 9525).",
  );

const certDevSchema = z
  .strictObject({
    useMkcert: z
      .boolean()
      .default(true)
      .describe(
        "Préférer mkcert (CA locale trustée) en dev → HTTPS sans erreur " +
          "navigateur (HMR/WSS). false = forcer le fallback auto-signé. Ignoré hors dev.",
      ),
  })
  .describe("Options de génération du certificat en développement.");

const certificatesSchema = z
  .strictObject({
    strategy: z
      .enum(["auto", "mkcert", "selfsigned", "explicit"])
      .default("auto")
      .describe(
        "Stratégie de fourniture du certificat. `auto` (défaut) = mkcert si " +
          "dispo en dev, sinon auto-signé. `explicit` = `key`/`cert` fournis " +
          "(PROD : Let's Encrypt, ingress…). `mkcert`/`selfsigned` = forcer. " +
          "La génération est un confort de DÉVELOPPEMENT — en prod, fournir un " +
          "vrai certificat (Nodefony n'est pas une autorité de certification).",
      ),
    ca: z
      .string()
      .default("")
      .describe("Chemin du CA bundle. Vide = auto-signé."),
    key: z
      .string()
      .default("")
      .describe("Chemin de la clé privée TLS. Vide = générée."),
    cert: z
      .string()
      .default("")
      .describe("Chemin du certificat TLS. Vide = généré."),
    privateKeyMode: z
      .number()
      .int()
      .default(0o600)
      .meta({
        description:
          "Permissions POSIX de la clé privée écrite sur disque (0600 = " +
          "lecture/écriture owner uniquement). Une clé TLS ne doit JAMAIS être " +
          "world-readable.",
      }),
    extraCaFiles: z
      .array(z.string().min(1))
      .default([])
      .describe(
        "Autorités de certification supplémentaires pour les requêtes SORTANTES " +
          "du processus (découverte OpenID, jeton, jeu de clés, API tierces) : " +
          "fichiers PEM, absolus ou relatifs à la racine de l'application, un " +
          "fichier pouvant porter une chaîne entière. L'équivalent porté par " +
          "l'application de NODE_EXTRA_CA_CERTS — sans syntaxe de shell, donc " +
          "identique sous Windows. Fichier illisible ou sans certificat = refus " +
          "au démarrage. La CA de développement générée par Nodefony n'a pas " +
          "besoin d'y figurer.",
      ),
    san: sanSchema.default(() => sanSchema.parse({})),
    dev: certDevSchema.default(() => certDevSchema.parse({})),
    selfSigned: selfSignedSchema.default(() => selfSignedSchema.parse({})),
  })
  .describe("Certificats TLS du serveur HTTPS et WSS.");

// ───────────────────────── websocket / websocketSecure (loose → ws) ──────────

const websocketSchema = z
  .looseObject({
    keepaliveInterval: z
      .number()
      .int()
      .positive()
      .default(20_000)
      .describe(
        "Intervalle (ms) des pings keep-alive — détecte les connexions zombies.",
      ),
    keepaliveGracePeriod: z
      .number()
      .int()
      .positive()
      .default(10_000)
      .describe(
        "Délai de grâce (ms) après un ping sans réponse avant fermeture.",
      ),
    closeTimeout: z
      .number()
      .int()
      .positive()
      .default(5000)
      .describe(
        "Timeout (ms) de fermeture propre avant destruction de la socket. Lu par Nodefony " +
          "(arrêt) ET transmis à `ws` (attente de la poignée de fermeture) : même sens. " +
          "Défaut 5 s, plus court que les 30 s de `ws`.",
      ),
    maxPayload: z
      .number()
      .int()
      .positive()
      .default(1024 * 1024)
      .describe(
        "Taille max (octets) d'un message WS entrant. Au-delà → close RFC 6455 " +
          "1009 « Message Too Big ». Défaut 1 MiB (secure-by-default anti DoS mémoire).",
      ),
    allowedOrigins: z
      .union([z.boolean(), z.string(), z.array(z.string())])
      .default(false)
      .describe(
        "Allowlist d'`Origin` acceptées au handshake WS (anti-CSWSH, OWASP " +
          "WSTG-CLNT-10 — les navigateurs n'appliquent PAS CORS aux WebSockets). " +
          "`false` (DÉFAUT) = same-origin : l'`Origin` doit correspondre au `Host` " +
          "(+ loopback toléré en development pour le dev cross-port). `true` = " +
          "désactive le contrôle (Origin filtré en amont). string/liste = Origins " +
          "cross-origin additionnelles : hostname exact (`app.example.com`) ou " +
          "wildcard un-label (`*.example.com`). Une requête SANS `Origin` (client " +
          "non-navigateur) est toujours acceptée.",
      ),
    // ── Options natives `ws@8` (ServerOptions) — câblées dans new WebSocketServer ──
    // Défauts alignés sur ceux de `ws@8.23` (sauf maxPayload, durci ci-dessus à 1 MiB).
    perMessageDeflate: z
      .union([
        z.boolean(),
        z.looseObject({
          serverNoContextTakeover: z
            .boolean()
            .optional()
            .describe(
              "Le serveur ne conserve PAS le contexte de compression entre messages " +
                "(moins de RAM par connexion, ratio de compression plus faible).",
            ),
          clientNoContextTakeover: z
            .boolean()
            .optional()
            .describe("Idem côté client (négocié dans le handshake)."),
          serverMaxWindowBits: z
            .number()
            .int()
            .min(8)
            .max(15)
            .optional()
            .describe(
              "Taille de la fenêtre LZ77 côté serveur (8-15) ; plus bas = moins de RAM.",
            ),
          clientMaxWindowBits: z
            .number()
            .int()
            .min(8)
            .max(15)
            .optional()
            .describe("Taille de la fenêtre LZ77 côté client (8-15)."),
          threshold: z
            .number()
            .int()
            .nonnegative()
            .optional()
            .describe(
              "Taille min (octets) d'un message pour être compressé. Défaut `ws` 1024.",
            ),
          concurrencyLimit: z
            .number()
            .int()
            .positive()
            .optional()
            .describe(
              "Nombre max d'opérations zlib concurrentes (back-pressure CPU). Défaut `ws` 10.",
            ),
        }),
      ])
      .default(false)
      .describe(
        "Compression permessage-deflate (RFC 7692). Défaut false : la compression coûte " +
          "CPU + mémoire et expose au zip-bomb (un petit payload compressé se décompresse " +
          "en message géant). `true` = options par défaut, ou objet pour régler fenêtres / " +
          "seuil / concurrence. N'activer que si le gain réseau le justifie.",
      ),
    skipUTF8Validation: z
      .boolean()
      .default(false)
      .describe(
        "Désactive la validation UTF-8 des frames texte (RFC 6455 §8.1). Gain CPU au prix " +
          "de l'acceptation de frames texte invalides — laisser false sauf charge extrême maîtrisée.",
      ),
    autoPong: z
      .boolean()
      .default(true)
      .describe(
        "Répond automatiquement par un pong à chaque ping entrant (RFC 6455 §5.5.2-5.5.3). " +
          "Laisser true — requis par le protocole et par le heartbeat des pairs.",
      ),
    maxPendingAutoPongs: z
      .number()
      .int()
      .nonnegative()
      .default(60)
      .describe(
        "Pongs automatiques en attente d'écriture au-delà desquels la connexion est COUPÉE " +
          "(ws@8.23+). Borne la mémoire face à un pair qui inonde de pings sans jamais lire : " +
          "chaque ping met un pong en file, et la file d'un pair qui ne lit pas grossit " +
          "jusqu'à l'épuisement du process. Un pair sain n'a jamais plus de quelques pongs en " +
          "vol. 0 = sans borne (vulnérable). Défaut 60, celui de `ws`.",
      ),
    maxFragments: z
      .number()
      .int()
      .nonnegative()
      .default(16 * 1024)
      .describe(
        "Nombre maximal de fragments d'un même message (ws@8.21+). Borne la mémoire face à " +
          "un pair qui découpe un message en une multitude de fragments minuscules : chacun " +
          "coûte une entrée en mémoire, que `maxPayload` ne compte pas. Un navigateur ne " +
          "fragmente presque jamais. 0 = sans borne (vulnérable). Défaut 16 384, celui de `ws`.",
      ),
    maxBufferedChunks: z
      .number()
      .int()
      .nonnegative()
      .default(256 * 1024)
      .describe(
        "Nombre maximal de morceaux reçus du réseau en attente d'analyse (ws@8.21+). Borne la " +
          "mémoire face à un pair qui envoie une rafale de tout petits paquets TCP. " +
          "0 = sans borne (vulnérable). Défaut 262 144, celui de `ws`.",
      ),
    allowSynchronousEvents: z
      .boolean()
      .default(true)
      .describe(
        "Émet les events ('message', 'ping'…) de plusieurs frames lues dans un même chunk " +
          "réseau de façon synchrone (ws@8.18+). true = meilleur débit ; false = un event par " +
          "tick d'event loop (latence plus régulière, plus équitable entre connexions).",
      ),
    // ── Backpressure SORTANTE (politique Nodefony, PAS une option ws) ──
    maxBackpressure: z
      .number()
      .int()
      .nonnegative()
      .default(4 * 1024 * 1024)
      .describe(
        "Seuil (octets) du buffer d'envoi par connexion (`ws.bufferedAmount`) au-delà duquel " +
          "`backpressurePolicy` s'applique. Borne la RAM d'envoi face à un client LENT À " +
          "RECEVOIR (anti-OOM) ; broadcast() amplifie (un seul lent peut plomber la diffusion). " +
          "0 = désactivé. Défaut 4 MiB.",
      ),
    backpressureCloseAfterDrops: z
      .number()
      .int()
      .nonnegative()
      .default(1000)
      .describe(
        "SOLDE de frames refusées au-delà duquel la connexion est FERMÉE (1013), en " +
          "politique 'drop' : +1 par frame refusée, −1 par frame envoyée. " +
          "POURQUOI un solde et pas un second seuil d'octets : une fois qu'on jette, plus " +
          "rien n'alimente la file — elle plafonne au seuil de drop et n'atteint jamais un " +
          "seuil supérieur, qui serait donc inatteignable (mesuré). Et pas une série remise à " +
          "zéro au premier envoi : la file d'un client bloqué oscille autour du seuil, chaque " +
          "envoi effacerait la série et il ne serait jamais fermé. Le solde, lui, distingue le " +
          "pic passager du client mort. 0 = ne jamais fermer. Défaut 1000.",
      ),
    backpressurePolicy: z
      .enum(["drop", "close"])
      .default("drop")
      .describe(
        "Action quand `ws.bufferedAmount` dépasse `maxBackpressure`. 'drop' = sauter la frame " +
          "pour ce client (il reste connecté, dégradable — idéal télémétrie/broadcast, défaut). " +
          "'close' = fermer le client (RFC 6455 close 1013 « Try Again Later »). La fusion " +
          "(coalesce) relève de la couche canal realtime, pas du transport.",
      ),
    // ── Borne de débit ENTRANTE (politique Nodefony, PAS une option ws) ──
    maxFramesPerSecond: z
      .number()
      .int()
      .nonnegative()
      .default(0)
      .describe(
        "Trames REÇUES admises par seconde et par connexion (unité : une trame, texte ou " +
          "binaire — la taille est bornée à part par `maxPayload`). Au-delà, la trame est " +
          "écartée AVANT tout décodage et comptée (`frameRateRejectedTotal` sur la sonde du hub " +
          "temps réel) ; la connexion reste ouverte. 0 = désactivée (défaut de toute la série 10). " +
          "Repère : 50 trames/s d'audio passent avec marge sous une borne de 200.",
      ),
    frameRateCloseAfterRejects: z
      .number()
      .int()
      .nonnegative()
      .default(1000)
      .describe(
        "SOLDE de trames écartées au-delà duquel la connexion est FERMÉE (1008, violation de " +
          "politique) : +1 par trame écartée, −1 par trame admise — même règle que " +
          "`backpressureCloseAfterDrops`. Un pic passager ne ferme pas ; seul un flux soutenu " +
          "au-delà du DOUBLE de `maxFramesPerSecond` fait monter le solde. Sans effet tant que " +
          "`maxFramesPerSecond` vaut 0. 0 = ne jamais fermer. Défaut 1000.",
      ),
  })
  .describe(
    "Serveur WebSocket (`ws@8`). Les options ci-dessus (+ loose : `verifyClient`, " +
      "`handleProtocols`, `path`, `WebSocket`…) sont transmises à `ws`. GÉRÉ par Nodefony et " +
      "donc NON exposé : `server`/`host`/`port`/`noServer` (forcé à `noServer` : l'upgrade du serveur " +
      "HTTP passe d'abord par le proxy inverse, puis par `ws`), " +
      "`clientTracking` (forcé true — requis par broadcast() + heartbeat), `backlog` (celui du " +
      "serveur HTTP). `keepalive*` sont des knobs Nodefony, pas des options `ws` ; " +
      "`closeTimeout` est lu par les deux, dans le même sens.",
  );

// ───────────────────────── statics (loose → serve-static) ───────────────────

const staticOptionsSchema = z
  .looseObject({
    cacheControl: z
      .boolean()
      .optional()
      .describe("Active le header Cache-Control."),
    maxAge: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        "Durée de cache (selon l'entrée : secondes pour defaultOptions, ms côté serve-static).",
      ),
  })
  .describe(
    "Options serve-static d'une entrée statique. Loose : index, dotfiles, etag, " +
      "lastModified… transmises telles quelles.",
  );

const staticEntrySchema = z
  .looseObject({
    path: z.string().describe("Chemin relatif à la racine projet."),
    options: staticOptionsSchema.optional(),
  })
  .describe("Répertoire statique servi.");

const staticsSchema = z
  .looseObject({
    enabled: z
      .boolean()
      .default(true)
      .describe(
        "Active le serveur de fichiers statiques intégré. `false` = AUCUN " +
          "montage config-driven (`web`/`assets`…) → 0 listener, 0 résolution de " +
          "chemin au boot. À mettre en production quand un reverse-proxy/CDN " +
          "(nginx, Caddy, Varnish) sert les statiques. N.B. : ne gate PAS les " +
          "montages programmatiques addMount() (assets Vite via @nodefony/frontend).",
      ),
    defaultOptions: staticOptionsSchema
      .default(() => ({ cacheControl: true, maxAge: 96 * 60 * 60 }))
      .describe(
        "Options appliquées à TOUTES les entrées (sauf surcharge). maxAge en secondes.",
      ),
    web: staticEntrySchema
      .default(() => ({
        path: "public",
        options: { maxAge: 30 * 24 * 60 * 60 * 1000 },
      }))
      .describe("Répertoire `web` servi par défaut depuis la racine projet."),
  })
  .describe(
    "Fichiers statiques (serve-static). Loose : chaque entrée additionnelle " +
      "(`assets`, …) est transmise. Dev uniquement — préférer un reverse-proxy en prod.",
  );

// ───────────────────────── session (strict) ─────────────────────────────────

const sessionCookieSchema = z
  .strictObject({
    maxAge: z
      .number()
      .int()
      .nonnegative()
      .default(0)
      .describe(
        "Durée de vie (s). 0 = cookie de session (fermé avec le navigateur).",
      ),
    httpOnly: z
      .boolean()
      .default(true)
      .describe("Inaccessible via JS (document.cookie) — protection XSS."),
    secure: z
      .boolean()
      .default(true)
      .describe("Envoyé uniquement via HTTPS. TOUJOURS true en production."),
    signed: z
      .boolean()
      .default(false)
      .describe("Signe le cookie avec le secret HMAC du kernel."),
    hostPrefix: z
      .union([z.boolean(), z.literal("auto")])
      .default("auto")
      .describe(
        "Préfixe `__Host-` du cookie de session (RFC 6265bis / OWASP : " +
          'anti session-fixation cross-subdomain). `"auto"` (défaut) = appliqué ' +
          "sur transport TLS (https/wss) uniquement ; `true` = toujours (l'opérateur " +
          "garantit le TLS côté client, ex. proxy terminant le TLS) ; `false` = jamais.",
      ),
  })
  .describe("Options du cookie de session.");

const sessionSchema = z
  .strictObject({
    strictMode: z
      .boolean()
      .default(true)
      .describe(
        "Rejette les IDs de session inconnus (crée une nouvelle session).",
      ),
    name: z
      .string()
      .min(1)
      .default("nodefony")
      .describe("Nom du cookie de session."),
    store: z
      .string()
      .min(1)
      .default("auto")
      .describe(
        "Store de session : `auto` (défaut — suit l'infra : cache redis > database " +
          "> sqlite local si drizzle chargé > repli memory) ou le nom d'un storage " +
          "enregistré (`memory` | `drizzle` | `mongoose` | `redis`). `memory` = " +
          "volatil (dev/charge). Vocabulaire unifié : données = `store` (≠ `driver`).",
      ),
    gcIntervalS: z
      .number()
      .int()
      .min(0)
      .default(600)
      .describe(
        "Intervalle de purge des sessions expirées (s), exécutée HORS hot-path " +
          "par un timer déterministe. 0 = timer désarmé (purge déléguée à un " +
          "worker / k8s CronJob, ou TTL natif du store Redis). Remplace le tirage " +
          "probabiliste PHP gc_probability/gc_divisor (famine à bas trafic + p99).",
      ),
    gcJitter: z
      .boolean()
      .default(true)
      .describe(
        "Étale le départ du gc d'un délai aléatoire (≤ 60 s) par process — évite " +
          "les balayages simultanés sur un store partagé en cluster (thundering herd).",
      ),
    idleTimeoutS: z
      .number()
      .int()
      .nonnegative()
      .default(1800)
      .describe(
        "Idle timeout (NIST SP 800-63B-4 / OWASP, s) : inactivité MAX depuis la " +
          "dernière activité (HTTP ou WS) avant invalidation. Rafraîchi par un " +
          "« touch » throttlé — l'activité réelle prolonge la session sans réécrire " +
          "le blob (NIST/OWASP : idle « since the last request »). Enforcement 100 % " +
          "serveur. 0 = pas d'expiration par inactivité. Défaut 1800 = 30 min.",
      ),
    absoluteTimeoutS: z
      .number()
      .int()
      .nonnegative()
      .default(43200)
      .describe(
        "Absolute timeout (NIST SP 800-63B-4 / OWASP, s) : âge MAX d'une session " +
          "depuis sa CRÉATION, JAMAIS prolongé par l'activité → borne la fenêtre " +
          "d'exploitation d'un identifiant volé même sur une session maintenue " +
          "active (re-auth forcée). Sans lui, le touch rendrait une session active " +
          "quasi éternelle (OWASP §Idle Timeout). 0 = désactivé. Défaut 43200 = 12 h.",
      ),
    refererCheck: z
      .boolean()
      .default(false)
      .describe("Vérifie que le Referer correspond au domaine courant."),
    cookie: sessionCookieSchema.default(() => sessionCookieSchema.parse({})),
  })
  .describe(
    "Gestionnaire de sessions. Le cookie ne porte QU'UN identifiant opaque " +
      "(32 octets CSPRNG, base64url) — rien n'est chiffré ni stocké côté client ; " +
      "l'état vit dans le store. Stores : `auto` (défaut) · memory · drizzle · " +
      "mongoose · redis (cf le champ `store`).",
  );

// ───────────────────────────── rateLimit (strict) ───────────────────────────
// Rate-limit GÉNÉRAL par IP des requêtes entrantes (P0.3). À NE PAS confondre
// avec `security.rateLimit` = backoff de LOGIN anti-bruteforce (NIST, par
// identifiant saisi). Ici : plafond de trafic par IP cliente, sur TOUTES les
// routes, en-têtes `X-RateLimit-*` + `429` (RFC 6585). Couvre AUSSI le HANDSHAKE
// WebSocket (l'upgrade EST une requête HTTP → même compteur ; au-delà du plafond,
// close RFC 6455 1013 « Try Again Later » au lieu d'un 429). Désactivé par défaut
// (cloud-native : souvent délégué à l'ingress/gateway ; opt-in explicite).
const rateLimitSchema = z
  .strictObject({
    enabled: z
      .boolean()
      .default(false)
      .meta({
        runtimeMutable: true,
        description:
          "Active le rate-limit général par IP (requêtes HTTP ET handshakes " +
          "WebSocket, même compteur). Défaut false (opt-in : coût hot-path + " +
          "souvent délégué à l'infra en cloud-native). Éditable à chaud " +
          "(HttpKernel reconstruit le compteur).",
      }),
    windowS: z
      .number()
      .int()
      .positive()
      .default(60)
      .meta({
        runtimeMutable: true,
        description:
          "Largeur de la fenêtre fixe, en secondes. Le compteur par IP repart à " +
          "zéro à chaque fenêtre. Défaut 60 s.",
      }),
    max: z
      .number()
      .int()
      .positive()
      .default(300)
      .meta({
        runtimeMutable: true,
        description:
          "Nombre max de requêtes par IP et par fenêtre. Au-delà : `429` + " +
          "`Retry-After`. Défaut 300 / 60 s (≈ 5 req/s soutenu). À ajuster selon " +
          "l'application.",
      }),
    maxTracked: z
      .number()
      .int()
      .min(1000)
      .default(100_000)
      .meta({
        description:
          "Borne mémoire : nombre max d'IP suivies simultanément. Au cap, purge " +
          "des fenêtres expirées puis éviction FIFO. Défaut 100 000.",
      }),
    gcIntervalS: z
      .number()
      .int()
      .positive()
      .default(300)
      .meta({
        description:
          "Intervalle (s) du balayage de purge des fenêtres expirées, hors " +
          "hot-path (GcScheduler du core). Défaut 300 s.",
      }),
    gcJitter: z
      .boolean()
      .default(true)
      .meta({
        description:
          "Étale le tick GC d'un jitter aléatoire (anti-thundering-herd multi-" +
          "pod). Défaut true.",
      }),
  })
  .describe(
    "Rate-limit général par IP des requêtes HTTP (P0.3) — distinct du backoff " +
      "de login de @nodefony/security. En-têtes `X-RateLimit-*` + `429` (RFC 6585).",
  );

// ───────────────────────── health (probes cloud-native) ─────────────────────

const healthSchema = z
  .looseObject({
    enabled: z
      .boolean()
      .default(true)
      .meta({
        runtimeMutable: true,
        description:
          "Expose les probes de santé. Réponses minimales sans fuite d'info " +
          '(`{"status":…}`), court-circuit TOTAL du pipeline : pas de session, ' +
          "pas de rate-limit (un kubelet throttlé = cascade de restarts), pas de " +
          "log par sonde.",
      }),
    livenessPath: z
      .string()
      .default("/livez")
      .describe(
        "Chemin de la probe liveness (k8s `livenessProbe.httpGet.path`). " +
          "Répond 200 tant que le process sert — Y COMPRIS pendant le drain " +
          "(un restart pendant le drain casserait le graceful shutdown).",
      ),
    readinessPath: z
      .string()
      .default("/readyz")
      .describe(
        "Chemin de la probe readiness (k8s `readinessProbe.httpGet.path`). " +
          "200 quand le boot est complet (`onPostReady`) ; 503 avant, et dès " +
          "le début du shutdown (le LB retire le pod AVANT le drain).",
      ),
    shutdownDelay: z
      .number()
      .int()
      .nonnegative()
      .default(0)
      .describe(
        "Délai (ms) entre la bascule readiness→503 et le début du drain — " +
          "laisse aux endpoints k8s/LB le temps de retirer le pod (fenêtre " +
          "réelle de propagation ~1-2 s). 0 (défaut) = drain immédiat ; " +
          "alternative opérationnelle : `lifecycle.preStop: sleep N` dans le " +
          "pod spec. À additionner au budget < grace period (30 s k8s).",
      ),
  })
  .describe(
    "Probes de santé cloud-native `/livez` + `/readyz` (liveness/readiness " +
      "k8s, HEALTHCHECK Docker) — servies par les serveurs HTTP et HTTPS.",
  );

// ───────────────────────── proxy (proxy inverse) ────────────────────────────
// Montages déclarés par l'application. Les refus vivent dans
// `src/proxy/rules.ts`, lus AUSSI par `ReverseProxy.mount()` : un montage écrit
// ici et un montage posé par un module obéissent aux mêmes règles.

const proxyMountSchema = z
  .strictObject({
    target: z
      .string()
      .describe(
        "Origine de l'amont : `scheme://hôte[:port]`, http ou https, SANS chemin " +
          "(ex. `http://127.0.0.1:8080`). Le chemin relayé est celui de la requête " +
          "(cf `stripPrefix`).",
      ),
    methods: z
      .array(z.string())
      .optional()
      .describe(
        "Méthodes relayées (casse indifférente). Une autre méthode n'est PAS relayée : la requête " +
          "suit le routage de l'application (404 si rien ne la prend). Absent = " +
          "toutes.",
      ),
    websocket: z
      .boolean()
      .default(false)
      .describe(
        "Relaie aussi l'upgrade WebSocket du préfixe (même origine, même " +
          "certificat que la page). Défaut false : un upgrade sur le préfixe reste " +
          "au serveur WebSocket de Nodefony.",
      ),
    stripPrefix: z
      .boolean()
      .default(false)
      .describe(
        "Retire le préfixe avant de transmettre (`/billing/factures` → " +
          "`/factures`). Défaut false : l'amont reçoit le chemin complet. ⚠️ Un " +
          "amont qui ignore son préfixe rendra des liens absolus (`/x`) et des " +
          "redirections qui sortent du montage.",
      ),
    preserveHost: z
      .boolean()
      .default(false)
      .describe(
        "Transmet le `Host` du client au lieu de celui de la cible. Défaut " +
          "false : l'amont reçoit son propre nom (ce qu'attend un serveur qui " +
          "filtre les noms d'hôte), le nom d'origine part en `X-Forwarded-Host`.",
      ),
    guardHost: z
      .boolean()
      .default(false)
      .describe(
        "N'accepte que les `Host` qu'un serveur de développement accepterait " +
          "lui-même : adresse IP, `localhost`, `*.localhost`, ou un nom de " +
          "`trustedHosts` — même sans `domainCheck`. Sinon 421, l'amont n'est " +
          "pas contacté. Pour un amont qui filtre les noms d'hôte (Vite et son " +
          "`allowedHosts`) : le `Host` réécrit vers la cible ne lui permet plus " +
          "de le faire.",
      ),
    stripHeaders: z
      .array(z.string())
      .default([])
      .describe(
        'En-têtes de requête à ne PAS transmettre (ex. `["cookie", ' +
          '"authorization"]` vers un amont qui n\'a pas à voir la session). Les ' +
          "en-têtes de connexion (RFC 9110 §7.6.1) ne le sont jamais.",
      ),
    timeoutMs: z
      .number()
      .optional()
      .describe(
        "Délai d'inactivité avec l'amont (ms) — dépassé avant la réponse (ou " +
          "avant le `101` d'un upgrade WebSocket) : 504. Absent = " +
          "`proxy.timeoutMs`. Ne s'applique pas à un WebSocket établi.",
      ),
    secure: z
      .boolean()
      .default(true)
      .describe(
        "Vérifie le certificat d'une cible https. `false` n'est accepté que " +
          "vers la boucle locale (`127.0.0.0/8`, `localhost`, `::1`) ; ailleurs, " +
          "fournir l'autorité de l'amont (`certificates.extraCaFiles`, ou " +
          "`NODE_EXTRA_CA_CERTS`).",
      ),
    accessLog: z
      .enum(["all", "errors"])
      .default("all")
      .describe(
        "Ligne d'accès des requêtes relayées : `all` (défaut) les écrit " +
          "toutes, `errors` seulement celles en échec (statut ≥ 400) — pour un " +
          "amont qui sert beaucoup de petits fichiers.",
      ),
  })
  .describe(
    "Un montage du proxy inverse : un préfixe d'URL relayé vers un amont.",
  );

const proxySchema = z
  .strictObject({
    timeoutMs: z
      .number()
      .int()
      .positive()
      .default(30_000)
      .describe(
        "Délai d'inactivité par défaut de tous les montages (ms) : un amont " +
          "muet au-delà rend 504 Gateway Timeout. Défaut 30 s.",
      ),
    connectTimeoutMs: z
      .number()
      .int()
      .positive()
      .default(5_000)
      .describe(
        "Délai d'ÉTABLISSEMENT de la connexion vers un amont (ms), distinct du " +
          "délai d'inactivité : un amont qui n'accepte pas la connexion rend 504 " +
          "sans tenir le client pendant `timeoutMs`. Défaut 5 s.",
      ),
    maxSockets: z
      .number()
      .int()
      .positive()
      .default(256)
      .describe(
        "Connexions simultanées maximales vers UN amont (pool keep-alive dédié " +
          "par montage) ; au-delà, les requêtes attendent un socket libre. Borne " +
          "aussi les tunnels WebSocket relayés, hors pool : au-delà, l'upgrade " +
          "rend 503. Défaut 256. Le pool ignore `HTTP_PROXY`/`NODE_USE_ENV_PROXY` : un " +
          "amont se joint en direct.",
      ),
    mounts: z
      .record(z.string(), proxyMountSchema)
      .default({})
      .describe(
        "Préfixe d'URL → amont. Consulté AVANT le routage : une route de " +
          "l'application sous ce préfixe ne sera jamais atteinte. ⚠️ Servi " +
          "AVANT le pare-feu, la CSRF et les en-têtes applicatifs (CSP, " +
          "Referrer-Policy, COOP) — l'amont porte sa propre politique d'accès ; " +
          "les en-têtes de transport (nosniff, X-Frame-Options, HSTS) sont posés " +
          "si l'amont ne les fixe pas, et les quotas (rate-limit, connexions " +
          "WebSocket par IP) s'appliquent. Correspondance " +
          "au préfixe le PLUS LONG. Refusés au démarrage : `/`, ce qui est sous " +
          "`/nodefony/` (administration) ou `/_vite/` (monté par " +
          "@nodefony/frontend), deux clés qui désignent le même préfixe.",
      ),
  })
  .superRefine((proxy, ctx) => {
    const seen = new Map<string, string>();
    for (const [prefix, mount] of Object.entries(proxy.mounts)) {
      const normalized = normalizePrefix(prefix);
      const twin = seen.get(normalized);
      if (twin !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["mounts", prefix],
          message:
            `« ${prefix} » et « ${twin} » désignent le même préfixe ` +
            `(${normalized}) — n'en garder qu'un`,
        });
      }
      seen.set(normalized, prefix);
      for (const problem of proxyMountProblems(prefix, mount, "config")) {
        ctx.addIssue({
          code: "custom",
          path:
            problem.field === "prefix"
              ? ["mounts", prefix]
              : ["mounts", prefix, problem.field],
          message: problem.message,
        });
      }
    }
  })
  .describe(
    "Proxy inverse : relaie un préfixe d'URL (requêtes et, sur demande, " +
      "WebSocket) vers un autre serveur, sur la MÊME origine que la page — un " +
      "seul certificat, l'amont peut rester sur la boucle locale. En-têtes de " +
      "connexion jamais transmis, `X-Forwarded-*` et `Via` posés, `trustedHosts` " +
      "appliqué, 502/504 sur amont injoignable/muet, boucle détectée (508).",
  );

// ───────────────────────── racine ───────────────────────────────────────────

/**
 * Section `grpc` — ce que servent les points d'entrée gRPC d'une application
 * (ADR-0026 D3, point 5). Lue au premier appel d'un service : une application
 * qui n'en déclare aucun ne la lit jamais.
 *
 * @experimental Surface gRPC, ADR-0026 D11.
 */
const grpcSchema = z
  .strictObject({
    grpc: z
      .boolean()
      .default(true)
      .describe(
        "Sert le protocole gRPC (HTTP/2 seulement : 5152, et 5153 si h2c est " +
          "activé). Défaut de l'adaptateur Connect.",
      ),
    grpcWeb: z
      .boolean()
      .default(true)
      .describe("Sert le protocole gRPC-Web, sur tous les serveurs actifs."),
    connect: z
      .boolean()
      .default(true)
      .describe(
        "Sert le protocole Connect (JSON ou binaire, `curl` compris), sur tous " +
          "les serveurs actifs.",
      ),
    readMaxBytes: z
      .number()
      .int()
      .min(1)
      .max(GRPC_MAX_MESSAGE_BYTES)
      .default(GRPC_DEFAULT_MAX_MESSAGE_BYTES)
      .describe(
        "Taille maximale d'un message REÇU, en octets (défaut 4 Mio), après " +
          "décompression : au-delà, statut 8 `RESOURCE_EXHAUSTED` et la " +
          "méthode n'est pas appelée. Sans borne, quelques Ko compressés " +
          "peuvent se décompresser en plusieurs Gio.",
      ),
    writeMaxBytes: z
      .number()
      .int()
      .min(1)
      .max(GRPC_MAX_MESSAGE_BYTES)
      .default(GRPC_DEFAULT_MAX_MESSAGE_BYTES)
      .describe(
        "Taille maximale d'un message ÉMIS, en octets (défaut 4 Mio) : au-delà, " +
          "statut 8 `RESOURCE_EXHAUSTED`, journalisé chez nous plutôt que " +
          "refusé par un client borné à 4 Mio.",
      ),
    requireConnectProtocolHeader: z
      .boolean()
      .default(false)
      .describe(
        "Exige l'en-tête `Connect-Protocol-Version` sur les requêtes Connect " +
          "(400 sans lui). Défaut `false` : le CSRF est déjà fermé par le type " +
          "de contenu et CORS, et l'exiger casse `curl` et le JSON écrit à la main.",
      ),
  })
  .refine((grpc) => grpc.grpc || grpc.grpcWeb || grpc.connect, {
    message:
      "grpc : au moins un protocole doit rester servi (grpc, grpcWeb ou connect) — " +
      "pour ne servir aucun service gRPC, n'en déclarer aucun.",
  })
  .describe(
    "Services gRPC déclarés par `@GrpcService` (ADR-0026) : protocoles servis " +
      "et bornes des messages, pour toute l'application. Expérimental.",
  );

export const httpConfigSchema = z
  .strictObject({
    headerServer: z
      .string()
      .nullable()
      .default("nodefony")
      .meta({
        runtimeMutable: true,
        description:
          "Valeur de l'en-tête `Server:`. `null` = ne pas exposer l'identité du " +
          "serveur (recommandé en production). Relu à chaque requête (éditable à chaud).",
      }),
    trustProxy: z
      .union([z.boolean(), z.string(), z.array(z.string())])
      .default(false)
      .describe(
        "Confiance envers les en-têtes `X-Forwarded-*` (RFC 7239). `false` " +
          "(DÉFAUT, secure) = ignorés. `true` = confiance totale (UNIQUEMENT si " +
          "reverse-proxy unique point d'entrée). IP/CIDR/liste/preset " +
          "(`loopback`/`linklocal`/`uniquelocal`) = confiance conditionnelle au socket.",
      ),
    trustedHosts: z
      .union([z.boolean(), z.string(), z.array(z.string())])
      .default(false)
      .describe(
        "Barrière `Host` testée AVANT le routing (anti Host-header injection). " +
          "Le domaine canonique (`kernel.domain`) est TOUJOURS accepté, + le " +
          "loopback (`localhost`/`127.0.0.1`/`[::1]`) en development. `false` " +
          "(DÉFAUT) = ce socle seul. `true` = bypass (tout `Host` passe — quand un " +
          "reverse-proxy filtre déjà le `Host`, cf cloud-native). string/liste = " +
          "vhosts additionnels : exact (`marseille.fr`) ou wildcard un-label " +
          "(`*.cdn.example.com`). N.B. : ce n'est PAS la liste des vhosts servis " +
          "(ça, c'est `@Domain` sur les contrôleurs) — juste la barrière sécu.",
      ),
    securityHeaders: securityHeadersSchema.default(() =>
      securityHeadersSchema.parse({}),
    ),
    maxBodySize: z
      .number()
      .int()
      .nonnegative()
      .default(1_048_576)
      .meta({
        runtimeMutable: true,
        description:
          "Taille max (octets) d'un corps de requête NON-multipart (JSON, " +
          "urlencoded, XML, brut) avant rejet RFC 9110 413 « Content Too Large ». " +
          "Vérifiée d'abord sur `Content-Length` (rejet avant lecture), puis en " +
          "continu pendant le streaming (anti chunked/Content-Length menteur). " +
          "Défaut 1 MiB (secure-by-default, anti DoS mémoire). 0 = illimité. Lu à " +
          "chaque requête (éditable à chaud). Le multipart a ses propres limites " +
          "(`upload.maxFileSize`/`maxTotalFileSize`).",
      }),
    upload: uploadSchema.default(() => uploadSchema.parse({})),
    queryString: queryStringSchema.default(() => queryStringSchema.parse({})),
    http: httpServerSchema.default(() => httpServerSchema.parse({})),
    https: httpsServerSchema.default(() => httpsServerSchema.parse({})),
    http2: http2Schema.default(() => http2Schema.parse({})),
    http3: http3Schema
      .default(() => http3Schema.parse({}))
      .meta({
        reserved: true,
        description:
          "RÉSERVÉ — serveur HTTP/3 (QUIC), nécessitera Node.js >= 28.",
      }),
    certificates: certificatesSchema.default(() =>
      certificatesSchema.parse({}),
    ),
    websocket: websocketSchema.default(() => websocketSchema.parse({})),
    websocketSecure: websocketSchema
      .default(() => websocketSchema.parse({}))
      .describe(
        "Serveur WebSocket Secure (wss://, port 5152). Même forme que `websocket`.",
      ),
    statics: staticsSchema.default(() => staticsSchema.parse({})),
    session: sessionSchema.default(() => sessionSchema.parse({})),
    rateLimit: rateLimitSchema.default(() => rateLimitSchema.parse({})),
    health: healthSchema.default(() => healthSchema.parse({})),
    proxy: proxySchema.default(() => proxySchema.parse({})),
    /**
     * Services gRPC servis par le pipeline (ADR-0026).
     *
     * @experimental Surface gRPC, ADR-0026 D11.
     */
    grpc: grpcSchema.default(() => grpcSchema.parse({})),
    wsMaxConnectionsPerIp: z
      .number()
      .int()
      .positive()
      .nullable()
      .default(null)
      .meta({
        runtimeMutable: true,
        description:
          "Backstop OPT-IN : plafond de connexions LONGUES CONCURRENTES par IP " +
          "cliente — sockets WebSocket ET flux SSE, un seul budget pour les deux. " +
          "`null` (DÉFAUT) = désactivé. Distinct de `rateLimit` (qui borne " +
          "le DÉBIT d'ouverture par fenêtre) : ici on borne le NOMBRE de connexions " +
          "simultanément ouvertes par IP. Au-delà, l'upgrade WebSocket est fermé " +
          "(RFC 6455 close 1013) et un flux SSE répond 429. ⚠️ PORTÉE PAR PROCESS (1 pod) : un vrai plafond GLOBAL/IP se " +
          "fait à l'INGRESS/LB — nginx `limit_conn`, HAProxy `sc_conn_cur`, " +
          "annotation k8s `nginx.ingress.kubernetes.io/limit-connections` — qui voit " +
          "TOUT le trafic, rejette AVANT que l'app paie le fd + le handshake TLS, et " +
          "couvre tous les pods. En cloud-native, laisser `null` et déléguer à " +
          "l'edge. N'activer (ex. 20) que sur bare-metal/VPS SANS ingress, comme " +
          "défense en profondeur. IP résolue forwarded-aware (RFC 7239 + trustProxy).",
      }),
  })
  .describe("Configuration de @nodefony/http.");

/** Type de sortie (config normalisée + défauts appliqués). */
export type IHttpConfig = z.infer<typeof httpConfigSchema>;
/** Type d'entrée (toutes sections omissibles — défauts du schéma). */
export type IHttpConfigInput = z.input<typeof httpConfigSchema>;

/**
 * LISTE BLANCHE des clés qu'une requête peut surcharger pour elle seule
 * (`overlayConfig("@nodefony/http", …)`, #494) : les quotas de corps et
 * d'envoi, lus au MOMENT de lire le corps (`Request.readBodyLimits`) — un
 * calque posé avant la lecture du corps (écouteur `onRequestScope`, organisation
 * reconnue à son nom d'hôte) les voit. Tout le reste est refusé : en-têtes de
 * sécurité, pare-feu, `trustProxy`, sessions, limites de débit, certificats —
 * et `queryString`, lu au constructeur de la requête, avant tout calque.
 * Chaque champ réutilise celui du schéma (mêmes bornes) sans son défaut.
 */
export const httpOverlaySchema = z
  .strictObject({
    maxBodySize: overlayField(httpConfigSchema.shape.maxBodySize),
    upload: z
      .strictObject({
        maxFileSize: overlayField(uploadSchema.shape.maxFileSize),
        maxTotalFileSize: overlayField(uploadSchema.shape.maxTotalFileSize),
        maxFiles: overlayField(uploadSchema.shape.maxFiles),
        maxFields: overlayField(uploadSchema.shape.maxFields),
        maxFieldsSize: overlayField(uploadSchema.shape.maxFieldsSize),
      })
      .partial(),
  })
  .partial()
  .describe("Clés de @nodefony/http surchargeables par requête.");

/** Calque accepté par `overlayConfig("@nodefony/http", …)`. */
export type IHttpOverlay = z.input<typeof httpOverlaySchema>;

/**
 * Défauts du module, matérialisés depuis le schéma (source unique). Toujours
 * valides par construction ; passés au `super(..., config)` du Module class.
 */
const config: IHttpConfig = httpConfigSchema.parse({});

export default config;
