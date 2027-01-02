# MEMORY.md — @nodefony/devkit

> Internals pour une IA en cours de session. Ultra-concis, zéro prose, zéro
> date : ce fichier décrit la vérité COURANTE du code — l'historique est dans
> `git log`. Mettre à jour = éditer la section concernée EN PLACE.

## Purpose

Trois choses. (1) Porte **HTTP** de la carte de visite d'une application (qui
répond, ce qui est chargé, où lire, quoi lancer). (2) **Le CONTENU des skills
d'agent** livrés par npm (`skills/`). (3) **Le serveur MCP** de l'application
(`POST /nodefony/mcp`) — les mêmes réponses, pour un agent qui appelle des
outils. Module `policy: "dev"` — absent en prod, ces trois portes avec.

Ligne de partage, elle tranche chaque cas : **le CŒUR porte ce qui doit marcher
sans rien installer et application cassée** (`card`, `check`, `inspect`,
`create`, `ai:sync`) ; **ce paquet porte ce qui doit se mettre à jour par npm**
(les skills). D'où `nodefony card` au cœur et `skills/` ici.

## Core Components

<!-- prettier-ignore -->
| Symbole | Fichier | Rôle |
| --- | --- | --- |
| `DevkitModule` | `index.ts` | `@services` + `@controllers` — AUCUNE commande CLI |
| `buildCard` | `nodefony/src/card.ts` | ré-export du cœur (`nodefony` → `cli/cardReport.ts`) |
| `DevkitService` | `nodefony/service/DevkitService.ts` | `getCard()` — dérive du Kernel, `source: "runtime"` |
| `DevkitController` | `nodefony/controllers/DevkitController` | `GET /nodefony/devkit/api/card` — mince, délègue |
| `nodefony_observe` | `nodefony/mcp/observe.ts` + `mcp/profileReport.ts` | outil LONG : relève le profileur par curseur (`IProfilerReader`, dep `getProfiler`) toutes les 2 s, progression par relevé, arrêt sur `run.signal`, rapport (verdict → anomalies → tableaux → JSON). Journal des 5xx lu AU RELEVÉ via `findAdminReadEntry`+`callAdminEndpoint` (même autorisation que `admin_call`, lignes ≤ WARNING seulement). Arrêt du kernel : écouteur `onTerminate` en TÊTE (dep `onShutdown`), le temps de l'appel → rapport partiel. Rendu partagé avec `nodefony_profile_route` (#644) |
| `nodefony_profile_route` | `nodefony/mcp/profileRoute.ts` + `mcp/shotClient.ts` | outil LONG qui TIRE lui-même N requêtes GET/HEAD sur un CHEMIN (`checkProfilePath` : hôte/schéma/`//`/antislash refusés), retrouve ses profils par le `x-request-id` posé (`nf-prof-<run>-<n>`), rend le rapport d'`observe` (champ `shot` de `IObservationContext`). Client `node:http` keep-alive, fermé en fin. Chauffe hors mesures. Identité : propriétaire du jeton si `admin:write`, `as` si rôles inclus (règle `ROLES_WITHIN` du conteneur, posée par `@nodefony/security` — `security/nodefony/src/rolesWithin.ts#rolesWithin` ; absente → `as` refusé), sinon anonyme. `as` ⇒ `scopesFor` exige `admin:write` À L'APPEL (porte protégée : défi `403 insufficient_scope` ; outil public, visible de tout jeton). Annotations : `readOnlyHint:false` (il ÉMET) |
| `ProfileSessionController` | `nodefony/controllers/ProfileSessionController.ts` | `POST /nodefony/devkit/profile-session` — HORS zone admin ; controller MINCE : `DevkitService.profileSessionGate().serve(this)`. La mécanique (ticket à usage unique, localité par défaut, ouverture par `authFlow.establishSessionFor(…, "devkit")`, 403 uniforme) est `defineTicketSessionGate` de `@nodefony/ai` ; devkit ne garde que `src/profileSession.ts` (`PROFILE_SESSION_FACTOR`, `PROFILE_SESSION_PATH`) |
| `watchToolStop` | `nodefony/mcp/shutdown.ts` | arrêt d'un outil long : signal combiné (agent qui part / serveur qui s'arrête) + attente bornée du rapport partiel — partagé par `observe` et `profile_route` |
| `McpController` | `nodefony/controllers/McpController.ts` | `POST /nodefony/mcp` — la porte : traduit HTTP ↔ JSON-RPC, ramasse les outils (`collectMcpTools`, sans cas particulier pour le catalogue). Le protocole vient de `@nodefony/ai`. Corps : texte illisible → `-32700` (le parseur HTTP le TAIT et rend `{}` : relecture de `request.data` sur ce seul chemin froid), JSON non-objet (`null`) → `-32600` |
| `devkitConfigSchema` | `nodefony/config/config.ts` | `{ enabled, mcp }` — source unique des défauts |
| `defineDevkitConfig` | `nodefony/config/defineModuleConfig.ts` | parse + freeze au boot |
| `DevkitError` | `nodefony/src/errors/DevkitError.ts` | erreurs typées du module |
| 16 skills | `skills/<nom>/SKILL.md` | `nodefony-dev` (GÉNÉRALISTE — la conduite d'une tâche, et il dit lequel des autres prendre), puis `nodefony-add-crud`, `nodefony-add-service`, `nodefony-authentication` (se CONNECTER), `nodefony-protect-route` (AUTORISER), `nodefony-devops`, `nodefony-add-realtime-channel`, `nodefony-add-realtime-binary` (des OCTETS sur la socket, codec CBOR), `nodefony-add-realtime-presence` (qui est là, juste sur N serveurs), `nodefony-add-grpc-service` (contrat `.proto` → contrôleur), `nodefony-migrate-schema`, `nodefony-notification` (COURRIEL : gabarit généré, `sendTemplate`, preuve `notification:check` → aperçu → Mailpit ; 100+ pièges, normes, grille caniemail), `nodefony-browser`, `nodefony-troubleshoot` (part du SYMPTÔME, script d'extraction du journal), `nodefony-security-review` (relit le DIFF avant commit : script `review-diff.mjs`, routes nouvelles croisées avec les zones lues dans `nodefony/config/`), `nodefony-upgrade` (MONTER de version : paquets verrouillés sous leur canal, `nodefony upgrade`, ruptures du changelog) — publiés (`files`) |
| Recherche dans la doc installée | `skills/nodefony-dev/scripts/docs.mjs` | Indexe `node_modules/{nodefony,@nodefony/*}/docs/**.md` (70 pages, 38 000 lignes) et rend chemin + LIGNE + extrait. Répond au trou que rien d'autre ne couvre : `rg` suit le `.gitignore` et ne descend pas dans `node_modules`, donc le sujet paraît ABSENT. Codes : 0 trouvé · 1 rien · 64 usage · **78 rien d'installé** — qui DIT « lance `npm install` », jamais « ce n'est pas documenté » |
| Sondes `nodefony-browser` | `skills/nodefony-browser/scripts/` | `inspect.mjs` (socle + 6 familles par `NF_BROWSER_FAMILIES` — a11y, rendu, reseau, perf, stockage, responsive ; verdict par famille, nom inconnu REFUSÉ en 64) · `watch.mjs` (frames WS, réponses ≥ 400) · `socket.mjs` (socket A→Z : accueil, abonnement, action, latence médiane, `api.request`, reconnexion — joué DANS la page, donc cookies et Origin réels) · `lib/{browser,wcag,probes}.mjs`. Exécutées SUR LE POSTE par défaut (le pilote conduit un navigateur déjà présent — rien à démarrer) ; dans le conteneur `<app>-browser` en DERNIER RECOURS seulement — mesure comparable, intégration continue, identifiants sensibles |
| Doc des sondes | `skills/nodefony-browser/references/` | `sondes.md` (chaque champ, lecture des verdicts, QUAND chaque famille se trompe) · `socket.md` (grammaire des frames, verdicts dont `SILENCIEUX` ≠ cassé). Chargées à la demande — le `SKILL.md` reste un index |
| Tests des sondes | `tests/browser-*.test.ts` | logique PURE sans navigateur (`wcag`, `probes`, importés via `browser-outils.ts`) + banc fonctionnel paramétré `NF_BROWSER_TEST_*` qui SKIPPE en DISANT pourquoi quand le décor manque — visable sur ce dépôt comme sur une app générée |

## Config

- `enabled: boolean = true` — interrupteur.
- `mcp.enabled = true` · `mcp.allowedOrigins = []` · `mcp.allowRemote = false` ·
  `mcp.tools = [...BUILTIN_MCP_TOOL_KEYS, "*"]` (`MCP_ALL_COMMANDS` : toutes les
  commandes de lecture ; un nom de commande n'en sert qu'une).
- ⚠️ **Piège Zod 4** : `mcpSchema.default(() => mcpSchema.parse({}))` — un
  `.default({})` plat ne ré-applique AUCUN sous-défaut.
- Surcharge par l'app : `use("@nodefony/devkit", { … })` · par l'environnement :
  `NF__DEVKIT__<CHEMIN>`.
- Défauts matérialisés par `devkitConfigSchema.parse({})` — ne jamais les retaper.

## Behaviors

- `onKernelRegister` valide la config et réassigne `this.options` AVANT que les
  `@services` ne soient instanciés (`onBoot`).
- `getCard()` ne CACHE rien : recalcul à chaque appel (route de dev appelée à la
  main — un cache mentirait au premier module ajouté).
- Portes conditionnelles : `/nodefony` si le module `studio` est chargé ;
  `/nodefony/documentation/api/tree` si `documentation` l'est. La condition porte
  sur les modules RÉELLEMENT chargés, pas sur le manifeste.
- Deux versions distinctes : `kernel.version` = celle de l'APP,
  `Nodefony.version` = celle du FRAMEWORK.
- **Les outils MCP sont ramassés à CHAQUE requête** (`collectMcpTools`), jamais
  mémorisés : intégrés autorisés par `mcp.tools`, puis `getMcpTools()` de chaque
  module de `kernel.modules`. Un module ajouté ou rechargé apparaît sans cache à
  invalider. Un écart (nom hors forme, collision, déclaration en échec) part en
  `WARNING` — jamais en silence.
- **Flux SSE PARESSEUX** (`McpController.#transport`) : `notify` n'existe que si
  `acceptsSse()` ; le flux s'ouvre au PREMIER `notifications/progress`
  (`renderSse({ maxEventBytes: 16 Mio })`), envois chaînés en série ; la réponse
  finale part sur le flux puis `close()`. Aucun envoi → JSON inchangé.
  Annulation = `context.signal` (abattu par le noyau à la fermeture sans `end()`).
  Règle de progression (jeton, croissance, cadence 100 ms, muet après fin) = cœur
  `mcp/progress.ts`. `subscriptions/listen` → 404/-32601 explicite (cœur
  `server.ts`). Journal `notifications/message` NON servi (déprécié par la révision courante de la norme, `MCP_PROTOCOL_VERSION`).
  Banc : outils `test_progress`/`test_progress_last` du module `test`.
- Exception d'outil : réponse `-32603` générique (cœur `server.ts`), détail rendu
  à côté (`IMcpHttpReply.failure`, jamais sérialisé) → journalisé `ERROR` par le
  controller. Banc : outil `test_crash` du module `test`.

## Gotchas

- **`nodefony_profile_route` joue un COMPTE par une vraie session** : le ticket ne quitte jamais le process, la route le rachète en boucle locale, la session porte TOUS les rôles du compte (pas les scopes du jeton) — d'où `admin:write` exigé, et `as` borné aux rôles inclus. Session détruite en `finally` (`sessions.destroyByRef`). L'audit écrit `login.success` raison `devkit`.
- **Le profil est collecté au `close` de la réponse, émis en différé** : dans le même process, le client peut finir de lire AVANT. `collectProfiles` attend (borné `PROFILE_COLLECT_WAIT_MS`) et COMPTE les manquants — ne jamais supposer le profil présent à la fin de la réponse.
- **Décorateurs de route en LITTÉRAUX** (`ProfileSessionController`) : la revue mécanique et l'inventaire lisent le source sans l'exécuter ; une constante leur cache le chemin (faux positif CSRF vécu). L'égalité avec `PROFILE_SESSION_PATH` est tenue par un test.
- **Annulation** : deux voies, un seul `run.signal` — fermeture du flux (révision MCP courante) OU `notifications/cancelled` (SDK officiel 1.32, révision PRÉCÉDENTE, qui annule dans un autre `POST` sans fermer). La table vit dans la porte de `@nodefony/ai` (`gate.ts#defineMcpGate`), clé = appelant + id. Banc : `tmp/scratch/mcp-profile-bench.mjs cancel` — le compte « sessions de admin » inclut celles des navigateurs (Studio) : comparer au compte AVANT le tir, jamais à 0.
- **Muter du code (preuve de test) SERVEUR ALLUMÉ empoisonne le cache turbo** : turbo calcule l'empreinte AU DÉBUT du build et lit le fichier plus tard — un fichier changé entre-temps est mis en cache sous la mauvaise empreinte, et REJOUÉ ensuite. Le superviseur ne passe plus par turbo pour un paquet au script `build` standard (`directBuildPlan`), mais le vérificateur du démarrage et les paquets hors gabarit (cœur, studio) si. Arrêter le serveur avant de muter ; en cas de doute, `npx turbo run build --filter=<pkg> --force` puis vérifier le `dist`.
- **`nodefony_observe` : la description publiée cite les CONSTANTES** (`N_PLUS_ONE_MIN_REPEATS`, `SLOW_ROUTE_P95_MS`, `EVENT_LOOP_BLOCK_MS`) — un test le verrouille. Le DEBUG du syslog peut porter la valeur d'un cookie de session : jamais dans le rapport (filtre ≤ WARNING). Sans jeton, le journal est fermé et le rapport le dit UNE fois.

- **La CLI ne passe PAS par ce module** : `nodefony card` (alias `devkit:card`)
  est un fast-path standalone du cœur (`CliKernel.start`), 0 boot. Motif : porté
  ici, il n'existait pas hors développement (`policy: "dev"` ⇒ « unknown
  command ») et le Kernel refusait de démarrer sur une app non construite — les
  deux situations où l'on cherche justement la carte.
- **Cette porte-ci est la SEULE qui connaisse les modules CHARGÉS**
  (`source: "runtime"`). La CLI répond à froid : modules INSTALLÉS, et elle le
  dit.
- **La route de la CARTE est derrière le pare-feu** dans toute app portant
  `@nodefony/security` → 401 sans session. Le pattern de la zone admin est
  `^/nodefony/[^/]+/api(/|$)` (`src/packages/@nodefony/framework/nodefony/config/config.ts`) : c'est le segment
  `api` qui déclenche la protection. C'est voulu ; la porte utilisable par un
  agent est la CLI (`nodefony card`).
- 🔴 **`/nodefony/mcp` n'a PAS de segment `api` → il échappe à cette zone.** Ce
  n'est pas un oubli : un client MCP ne sait pas présenter une session Nodefony
  (il ne connaît qu'un jeton OAuth), donc derrière le pare-feu la porte serait
  inutilisable. **Conséquence : `checkMcpAccess` (Origin + localité) et
  `policy: "dev"` sont la SEULE protection de cette route.** Toute donnée
  ajoutée à un outil MCP doit être jugée à cette aune.
- 🔴 **Le PROTOCOLE MCP n'est pas ici, il est dans `@nodefony/ai`**
  (`nodefony/mcp/`) : `handleMcpMessage`, `checkMcpAccess`, `collectMcpTools`,
  `mcpText`. Ce paquet n'en ré-exporte RIEN — deux surfaces pour une brique
  divergent en silence. Motif : un module `policy:"dev"` disparaît en
  production, donc y loger le protocole obligerait tout autre serveur MCP à le
  redéclarer.
- **Catalogue `nodefony_*` ICI** (`nodefony/mcp/tools.ts` : `builtinMcpTools`,
  `selectBuiltinMcpTools`, `BUILTIN_MCP_TOOL_KEYS`, `IMcpToolDeps`), déclaré par
  `DevkitModule.getMcpTools()` → `DevkitService.mcpTools()`. `inspect`, `card` et
  toute commande à `readState()` n'y sont PAS écrits : ils sont projetés depuis
  `CliKernel.liveCommands()`, collectés APRÈS les outils écrits à la main. Le préfixe
  `nodefony_` est réservé aux modules `@nodefony/*` par la collecte de `ai` :
  un module d'application ne peut pas s'y substituer, quel que soit l'ordre de
  chargement. ⚠️ `nodefony_check` scanne le dépôt réel (~4 s) : tout test qui
  l'exerce porte un `timeout` explicite (défaut vitest 5 s → rouge en CI).
- 🔴 **L'appelant vient de `mcp.authorization`, et le rôle est ÉTEINT par
  défaut.** `authorizationServers` vide → appelant anonyme
  (`{authenticated:false, scopes:[]}`), donc tout outil déclarant `scopes`/
  `requiresAuth` est retenu (fail-closed), absent de `tools/list` et
  inappelable. Non vide → `authorizeProtectedResource` (cœur) tranche :
  `anonymous` · `authenticated` · `challenge` · `unverifiable`.
  🔴 **Présenter MAL ne vaut pas moins que ne rien présenter** : « rien
  présenté » couvre l'en-tête ABSENT **et** le `Bearer` vide (variable non
  substituée) — 401 sans code d'erreur, ou `anonymous` si toléré ; seul un
  AUTRE schéma est un 400 `invalid_request`. Et un jeton REJETÉ sur une porte
  `anonymous: true` est servi en anonyme (`rejected` → `WARNING`), jamais en
  401 : il n'obtient rien de plus qu'un inconnu, mais le client ne meurt plus
  sur un jeton expiré. `anonymous: false` (prod) ⇒ 401 `invalid_token`.
  Un en-tête `Bearer ${…}` jamais substitué est DIT (`WARNING` + le geste).
  La rétention d'outil part en `DEBUG` (`onWithheld`), pas en `WARNING` :
  c'est un catalogue filtré qui fonctionne.
- 🔴 **La vérification du jeton est un service du CONTENEUR, `accessTokenVerifier`**
  (contrat `IAccessTokenVerifier`, cœur). Ce module est `policy:"dev"` et ne peut
  pas dépendre de `@nodefony/security`. Rôle déclaré + service absent = `503` +
  `CRITIC`, jamais un porteur accepté sans lecture. **L'implémentation est
  livrée par `@nodefony/security`** (`RemoteJwtVerifier`, service
  `accessTokenVerifier`, JWKS distant RFC 8414) — posée sous LA MÊME constante
  du cœur, donc ce module ne le nomme jamais.
- **`resource` (l'audience) s'ÉCRIT, ne se dérive JAMAIS du `Host`.** Sinon URI
  publiée et audience attendue viennent toutes deux de la requête : un `Host`
  forgé obtient un jeton d'audience arbitraire ET passe la vérification — la
  liaison d'audience (RFC 8707) ne protège plus rien. Validée au boot par
  `canonicalResourceUri`, la fonction qui composera le document.
- **Les SCOPES publiés sont DÉRIVÉS, jamais écrits.**
  `DevkitService.declaredMcpScopes()` = `mcpDeclaredScopes` sur l'allowlist +
  `kernel.modules` → union triée des `IMcpTool.scopes`. Deux lecteurs, une
  source : `scopes_supported` du document RFC 9728 et le `scope` du défi
  RFC 6750. Aucune clé de config ne double cette liste (elle publiait
  `admin:write` qu'aucun outil n'exige, et taisait le scope de tout outil de
  module). Vide ⇒ le champ est OMIS du document. Les dépendances des outils
  viennent de `mcpToolDeps()` — composées par le SERVICE, pas par la porte,
  parce que les deux questions (« que sert-on ? », « qu'exige-t-on ? ») les
  réclament.
- **Le module DÉCLARE sa ressource, il ne PUBLIE pas le document.**
  `DevkitService.publishedProtectedResources()` rend une entrée quand
  `mcp.enabled` et qu'au moins un serveur d'autorisation est déclaré ; c'est
  `@nodefony/framework` qui monte `/.well-known/oauth-protected-resource/nodefony/mcp`
  (chemin **dérivé** par `protectedResourceMetadataPath`, jamais un littéral).
  Un controller local ferait une SECONDE implémentation de la règle que porte
  déjà le pare-feu — deux copies divergent, et se disputent un chemin que
  `Router.createRoute` attribue au premier arrivé sans un mot.
- 🔴 **Le document n'est servi que sur l'autorité de `resource`.** Un client
  conforme REJETTE un document dont la `resource` ne correspond pas à ce qu'il
  interrogeait (RFC 9728 §3.3) et s'arrête là, quand un `404` l'aurait laissé
  continuer. Conséquence pratique : entrer par une autre porte que celle
  déclarée (`.mcp.json`) ne rend rien — c'est voulu, et un banc qui entrerait
  ailleurs mesurerait autre chose que ce qu'un client vit.
  Rôle éteint → `404`, jamais un document sans `authorization_servers`.
- **`mcp.tools` ne filtre QUE les outils intégrés et les commandes projetées**
  (`commandMcpTools`, `@nodefony/ai`). Un outil déclaré par un
  module est publié sans condition : exiger qu'il soit AUSSI nommé en config en
  ferait un outil accepté puis jeté — présent dans le code, absent de
  `tools/list`, sans un message. Les intégrés passent en TÊTE de la collecte,
  donc aucun module ne peut se substituer à `nodefony_inspect`.
- **La redaction des secrets vit dans le PRODUCTEUR, pas dans la porte**
  (`KernelAdminApi.safeConfig`). C'est ce qui fait qu'un outil MCP ne révèle
  rien de plus que la console d'administration. Vécu : `encryptionKey` sortait
  en clair parce que le motif du data plane et `pathLooksSecret` avaient
  divergé — corriger la porte n'aurait rien réglé pour la CLI ni pour Studio.
- **Aucune garde `@IsGranted`** sur le controller : l'ajouter imposerait
  `@nodefony/security` à toute app qui installe le devkit, y compris celles sans
  firewall. C'est la `policy` qui protège, pas un rôle.
- Une porte de plus se branche sur `buildCard` (dans le cœur, exporté par
  `nodefony`), jamais sur le service : la brique pure est le point de
  réutilisation.
- La clé de CONTENEUR (`super("devkit", …)`) n'est pas le nom de la CLASSE :
  `container.get("devkit")`.
- **Les skills sont du CONTENU, pas du code** : ni import, ni build, ni test
  d'exécution — `files` les publie tels quels. Un skill se corrige ICI et la
  correction part par `npm update`. Ne JAMAIS le recopier dans une app.
  Exception d'un `scripts/` : il n'entre ni au build ni au `tsconfig` (`.mjs`,
  hors `include`), et s'éprouve en l'EXÉCUTANT dans le conteneur — c'est sa
  seule preuve.
- **Ce que le skill décrit doit valoir pour une app QUELCONQUE**, jamais pour ce
  dépôt : pas de sélecteur d'une bibliothèque de composants, pas de route de
  Studio, aucun chemin de connexion deviné (`NF_BROWSER_LOGIN` n'a **pas** de
  défaut — deviner enverrait la sonde mesurer une page d'erreur en croyant
  s'être authentifiée). Les skills du dépôt (`.claude/skills/`) sont un AUTRE
  public : ils restent à eux, on ne les fusionne pas avec ceux-ci.
- **Les commandes d'un skill s'écrivent pour les TROIS plateformes** : une ligne
  chacune, sans substitution `$(…)`, sans tube, sans continuation `\`, sans
  `grep`, **sans enchaînement `&&` / `||`** — rien de tout cela n'existe dans
  `cmd.exe`, et `&&` est une ERREUR DE SYNTAXE pour Windows PowerShell 5.1, le
  shell préinstallé. Ce qui doit être extrait d'une page l'est par la sonde
  elle-même (champ `scripts`), pas par un `curl | grep` que Windows ne sait pas
  exécuter. Le gate ne contrôle que les blocs SHELL : `&&` est légitime dans un
  bloc `ts`, c'est l'opérateur du langage.
- **Les sondes s'exécutent aussi HORS conteneur** — `browser-demarrage.test.ts`
  lance les quatre scripts avec le Node de la suite et éprouve leurs chemins de
  REFUS (codes 64), qui ne demandent ni serveur, ni docker, ni navigateur. C'est
  la seule exécution réelle de ce code sous **Windows** et macOS : le banc
  fonctionnel, lui, mesure toujours du Linux puisqu'il passe par le conteneur.
- **Un état d'authentification appartient à un COMPTE** — le fichier porte
  l'identifiant (`authStateName`, `lib/probes.mjs`). Un nom unique le faisait
  reprendre quel que soit l'utilisateur demandé : on réclamait une mesure sous un
  compte de moindre privilège et l'on obtenait celle de l'administrateur, sans un
  mot — un canal pourtant refusé s'ouvrait. Mesuré, puis gardé par les deux
  passes du test de refus de canal.
- **Le refus de canal se MESURE aussi sur une app générée — en deux gestes, pas
  en le sautant.** Une application fraîche n'a qu'un compte et aucun canal fermé,
  d'où la tentation de neutraliser le cas. `security:user:add <id> -r ROLE_USER`
  donne le second compte, et `@RealtimeChannel(nom, { roles })` ferme un canal —
  posé sur le MÊME endpoint que le canal ouvert, sinon les deux passes ne portent
  pas sur des canaux comparables. Décor complet en tête de
  `tests/browser-fonctionnel.test.ts`.
- **`docker cp <dossier>/. <cible>` — le `/.` est OBLIGATOIRE** : sans lui, une
  seconde copie IMBRIQUE un dossier de plus au lieu de remplacer, et l'on
  exécute une version périmée sans aucun message. Vécu en écrivant ce skill.
- **Le verbe qui les pose vit au CŒUR** (`nodefony ai:sync` →
  `src/nodefony/src/cli/aiSync.ts`, fast-path standalone). Même motif que
  `card` : porté ici (`policy: "dev"`), il répondrait « unknown command » dans un
  terminal sans `NODE_ENV`. `create app` appelle `syncSkillPointers` après
  l'install et avant `git init`.
- **🔴 Tout skill publié se PRÉFIXE `nodefony-`** — dossier ET `name:` du
  frontmatter (les deux, sinon la découverte l'écarte). Le motif n'est pas
  l'esthétique : les pointeurs atterrissent dans le `.agents/skills/` de
  l'application, **le même dossier où l'utilisateur écrit les SIENS**. Sans
  namespace, son `add-crud` métier et le nôtre se disputent un nom — et c'est
  `ai:sync` qui écraserait le sien à la prochaine synchronisation. Le préfixe dit
  à qui appartient le skill ; c'est sa seule raison d'être, et elle suffit.
  Même convention que les skills du dépôt, pour la même raison de namespace.
- **La découverte ne connaît PAS ce paquet** : elle scanne tout
  `node_modules/@nodefony/*` **et** `modules/*` de l'app, et retient tout dossier
  portant un `SKILL.md`. Un module tiers livre ses skills sans qu'on touche au
  cœur. Un `name:` de frontmatter différent du dossier fait ÉCARTER le skill.
- **`files` doit contenir `skills`** — un `files` qui désigne un dossier absent
  ne fait pas échouer `npm pack`, il publie sans (même piège que `dist/`).
- **🔴 Le pointeur ne transmet que la PREMIÈRE PHRASE de la description**
  (`readSkillHeader`, cœur). Déclencheurs et « à charger AVANT de… » n'atteignent
  JAMAIS l'application : ce qui décide de l'invocation là-bas, c'est cette phrase
  et elle seule. Elle doit donc dire QUOI et QUAND, et **nommer Nodefony** — un
  agent qui ne voit qu'elle doit comprendre de quel framework on parle.
  `src/nodefony/src/tests/aiSync.test.ts` le contrôle sur chaque skill livré ;
  il a mordu dès le premier run.
- **🔴 Ce qui atteint un agent s'EXÉCUTE — la prose, non.** Mesuré sur les 1020
  transcripts du banc, à fenêtre d'existence égale : un SCRIPT cité comme commande
  dans la porte est lancé dans **80 %** des runs, un `SKILL.md` ouvert dans **17 %**,
  une page de `references/` dans **0 %**. Corollaires pour tout skill livré :
  lui donner un script plutôt qu'un chapitre, faire NOMMER ce script par la porte
  (`AGENTS.md`), et ne pas déporter en `references/` ce dont l'agent ignore avoir
  besoin — il ne l'ouvrira pas. Les sondes « a chargé le skill nodefony-dev » et
  « a cherché dans la doc installée » du banc surveillent ce taux.
- **Les skills livrés sont CONTRÔLÉS** par `skills-doc` au même titre que ceux du
  dépôt (`npm run skills:check`). Ils ne l'étaient pas : deux descriptions hors
  standard (1559 et 1339 car., plafond 1024) sont parties chez des utilisateurs.
  Quand un nom existe des DEUX côtés (`nodefony-browser`, `nodefony-migrate-schema`),
  les deux sont contrôlés mais la fiche publique revient au dépôt.
- **Aucun `postinstall`** : `--ignore-scripts` est courant, c'est un vecteur
  d'attaque npm connu, et écrire dans un dossier versionné à chaque installation
  produit des diffs surprises.
