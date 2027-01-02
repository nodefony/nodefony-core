# MEMORY.md — Kernel / Module / CliKernel

> IA uniquement — ultra-concis. Voir README.md pour la doc humaine.

## Docs liées

- [`../../MEMORY.md`](../../MEMORY.md) — workspace core (Service base de Kernel/Module)
- [`injector/MEMORY.md`](injector/MEMORY.md) — DI utilisée dans `addService`/`addModule`
- [`../cli/MEMORY.md`](../cli/MEMORY.md) — Cli/Command (CliKernel `extends Cli`)
- [`../syslog/MEMORY.md`](../syslog/MEMORY.md) — logger via `initializeLog()`
- Consommateurs : [`../../../packages/@nodefony/http/MEMORY.md`](../../../packages/@nodefony/http/MEMORY.md) | [`../../../packages/@nodefony/framework/MEMORY.md`](../../../packages/@nodefony/framework/MEMORY.md)
- [`../../../../CLAUDE.md`](../../../../CLAUDE.md) — règles projet

---

## Kernel (`Kernel.ts`)

**Purpose**: Orchestrateur principal du framework. `extends Service implements IKernel`.

**Profil d'exécution = `kernel/runProfile.ts`** (module FEUILLE, 0 état, 0 import de `Kernel`) :
`RunLifetime`, `IRunProfile`, `CONSOLE_RUN_PROFILE` / `CONSOLE_DATA_RUN_PROFILE` /
`CONSOLE_SCHEMA_RUN_PROFILE`, `runNeedsExternalServices`, `runWorksOnSchema`, `storeConnectivity`,
`runWillServeTraffic`. `Kernel.ts` ré-exporte TOUT (surface `.d.ts` identique, `export *` de
`types/nodefony.d.ts`, importeurs directs) et n'en consomme que `CONSOLE_RUN_PROFILE` (ctor) et
`runWillServeTraffic` (`loadApp`). `types/IKernel.ts`, `ICliKernel.ts`, `ICommand.ts` importent le
type canonique — plus de miroir écrit à la main (`tests/runProfile.test.ts` le verrouille par
IDENTITÉ de type au typecheck).

**Réseau = `kernel/kernelNetwork.ts`** (`KernelNetwork`, module FEUILLE, COMPOSÉ : champ privé
`network` construit au ctor — c'est LÀ que l'instantané `os.networkInterfaces()` est relevé, 1 appel
système, lecteur injectable) : `interfaces` (accesseur get/set du Kernel, même sémantique qu'un champ),
`interfacesFilter`, `getNetworkInterfaces`, `getNetwork`, `getFirstExternalInterface` délégués sans
allocation. `domain`/`setDomain` RESTENT sur Kernel (`domain` = chemin de requête). Types
`NetworkInterface`/`FamilyType`/`FilterInterface` déclarés là, ré-exportés par `Kernel.ts` et le barrel.
**Stores = `kernel/kernelStores.ts`** (`KernelStores`, feuille, COMPOSÉ : champ privé `stores` alloué au
ctor, 2 emplacements `null`) : `infra` (mémo, `process.env` lu au PREMIER accès — jamais capturé —,
source injectable ; un accès qui lève ne mémoïse rien), `storeResolutions` (tableau NEUF à chaque
lecture), `registerStoreResolution` (Map, ordre d'insertion, même brique = remplacement EN PLACE,
provenance TOUJOURS dérivée de `configured`). Getters/méthode du Kernel délégués. Verrous :
`tests/kernelNetwork.test.ts`, `tests/kernelStores.test.ts` (machine et env INJECTÉS, vus rouges).
**Disponibilité = ÉTAT sur le Kernel, ENTOURAGE dans `kernel/kernelReadiness.ts`** : le champ privé
`readiness` (`ReadinessRegistry`, porteur de l'entier `blocked`) RESTE un champ direct du Kernel — seul
propriétaire, créé au premier `setReadiness` (`??=`), remis à `null` par `clearReadiness` quand il est
vide — pour que `servable` → `readinessBlocked` (chemin de requête, `/readyz`) ne gagne aucune
indirection. `KernelReadinessPublisher` (feuille, champ privé `readinessPublisher`, alloué au premier
`setReadiness`, JAMAIS libéré) porte `publish(rapport)` (fichier d'état, signature `#published` = SEULE
propriétaire, écriture seulement si l'état change) et `logFlip(rapport)` (INFO « libérée » / CRITIC
« RETENUE » + noms et raisons) ; il reçoit le Kernel typé `IReadinessHost` (`path` et `log`, lus à
l'appel). `setReadiness`/`clearReadiness`/`readinessReport` restent des méthodes du Kernel (orchestrateurs
courts). Verrous : `tests/kernelReadiness.test.ts` (Kernel + publieur à hôte fictif), `tests/readinessRegistry.test.ts`.

**Journal = `kernel/kernelLog.ts`** (`KernelLogSetup`, feuille à l'exécution — seul import de `./Kernel` : `import type`, COMPOSÉ : champ privé `logSetup`, alloué au premier `initializeLog` (`??=`) et CONSERVÉ) : porte le corps de `initializeLog` (sink `stdout`/`file`/`null`, tampon, couleur ANSI, ring, drivers du backplane par fabriques, seuil de sévérité, `NF__DEBUG`) et `#mountedTransports` — SEUL propriétaire des transports d'écriture montés, retirés au passage suivant (la dédup d'`addTransport` se fait par NOM : elle ne remplace pas ce démontage). `initializeLog` est appelé deux fois par boot (`start()` puis `loadApp()`), d'où l'instance conservée. L'hôte est typé `ILogHost` : `options.log`, `syslog`, `environment`, `isTTY`, `cli`, `initSyslog` LUS à l'appel, et `debug` (écrit une fois : `log.debug` ne le pose que sans CLI et si rien ne l'a posé). Ces champs restent au Kernel (`isTTY` = famille terminal/superviseur ; `debug`/`environment` = identité). Verrous : `tests/kernelLog.test.ts` (via le Kernel, puis la classe devant un hôte fictif dont chaque valeur CHANGE entre deux passages), `tests/LogBackplaneWiring.test.ts`.

**Terminal & superviseur = `kernel/supervisorLink.ts`** (`SupervisorLink`, feuille à l'exécution, COMPOSÉ : champ PUBLIC `readonly supervisorLink`, alloué au ctor dans TOUS les modes — objet inerte sans superviseur). SEULE sortie et seule entrée typées `DevChannelMessage` côté noyau (hors relais `resize`, écouté seul par la porte `runtime/isTerminal.ts` avant que le noyau n'existe) : `send(m)` (→ `sendToSupervisor`, rend `false` sans superviseur, 0 alloc) et `listen(h)` (→ `listenToSupervisor`, n'attache RIEN sans superviseur, désinscription partagée `noop`). **Relance demandée par l'application** : `requestRestart()` → message `restart-request` (`devChannel.ts#IDevRestartRequest`, instance gelée unique, 0 alloc) ; `false` sans superviseur. Côté superviseur `serverMessages.ts#routeServerMessages` → `DevSupervisor.#restartRequested` → `#restartFromPrompt` (même chemin que `/restart`, ligne `↻ redémarrage demandé par le serveur` ; refus nommé en jaune). AUCUNE route livrée : l'app l'expose derrière son pare-feu (doc `docs/kernel.md`). Verrous : `supervisorLink.test.ts`, `devHeldWiring.test.ts`, `devSupervisorCrash.test.ts` (superviseur réel, nouveau pid). **Perte du superviseur** : `stopOnSupervisorLoss(target)` (appelé par `Kernel.startBoot` juste après `prepareDevScreen`) → `devChannel.ts#terminateOnSupervisorLoss` : `once("disconnect")` (SIGKILL/TerminateProcess/console fermée) → erreurs de stdout/stderr absorbées (tube vers un superviseur mort = `EPIPE`, fatal sans écouteur, tuait l’arrêt au milieu) puis `terminate(0)` SAUF si `isTerminating` (pas de second arrêt) ; rejet → `exit(1)`. Écouteur jamais retiré : il vit jusqu’à la sortie qu’il provoque. Verrous : `tests/supervisorLink.test.ts` (#908) + `tests/devSupervisorHeld.test.ts` (vrai superviseur, sortie héritée ; `fixtures/held/pipe-parent.mjs`, sortie en tubes). `supervised` = `NF_DEV_CHILD === "1"` constaté UNE fois à la construction (constante `DEV_CHILD_ENV` du socle sans import `service/dev/devChannelBase.ts`, seule source du nom — le superviseur n'importe AUCUN code du noyau : `DevSupervisor` la pose, le lien la lit ; `DevCommand` et `BootReporter` lisent `kernel.supervisorLink.supervised`, plus d'option `supervised` ni de lecture d'env). Porte les trois drapeaux de l'écran (`suppressBootBanners`, `reporterOwnsHeader`, `devHeaderDeferred` — accesseurs get/set sur le Kernel, écrits par `BootReporter`/`prepareDevScreen`), `startupOutputMode`, `frameworkVersion`, `devHeader`, `printDevHeader` (délégués, même signature) et `prepareDevScreen()` (l'ancien bloc splash de `startBoot` : page propre + bandeau différé en TTY, bandeau immédiat sinon, rien au rechargement/en rendu machine/hors dev/sans CLI ; pose `reporterOwnsHeader`). Hôte `ISupervisorHost` (`environment`, `isTTY`, `projectName`, `typeCluster`, `cli`) LU à l'appel ; `env` et `endpoint` (forme de `process`, `IDevChannelEndpoint`) INJECTABLES. ⚠️ `isTTY` reste un champ DIRECT du Kernel (lu à chaud par `initializeLog`/`startBoot`/commandes, POSÉ par des tests) — le lien ne le copie pas. ⚠️ `sendMessage` (enveloppe PM2 `process:msg`) n'est PAS ici : cf Cluster. **Services portés (ADR-0030)** : `heldServices(owner)` → `HeldServicesClient` (un par propriétaire, `null` sans superviseur = verdict « mode porté ») ; l'appel DÉCLARE le propriétaire. `reportHeldOwners()` envoie UNE fois `held-owners` (liste des déclarés, vide comprise), appelé par `Kernel.onReady` juste avant `onPostReady` → le superviseur arrête les services des autres. `Kernel.heldServices` délègue (déclaré sur `IKernel`). **Voie en direct de l'invite (ADR-0013 §6)** : `serveCommands(execute, onError)` → `JsonRpcPeer<DevEvents, …, DevActions>` sur le membre `rpc` du canal (sortie `devChannel.ts#sendRpcToSupervisor`, qui ne relaie PAS le `false` de `send()` — arriéré ≠ non émis), `registerCall("command.execute")` (params vérifiés `isCommandExecuteParams` ≤ 64 Kio → `-32602` ; réponse > 1 Mio de JSON → `-32010` `LIVE_RESULT_TOO_LARGE` `{bytes,max}`), puis, SI l'exécuteur porte `complete`, `registerCall("command.complete")` (Tab : params `isCommandCompleteParams` — au moins le mot en cours —, propositions `boundCompletionItems` ≤ 200, mot sans blanc, détail ≤ 80), puis notification `dev.ready`. Appelé par `Kernel.onReady` APRÈS `onPostReady` et le garde-fou 0-serveur ; exécuteur `kernel/liveCommand.ts#liveCommandExecutor(this.cli)` : `CliKernel.findCommand(nom)?.readState(args, ctx)` (intégrées ET commandes de module — `Cli.getCommand` ne voit pas `Module.commands`, qui ne sont rangées que dans commander) (JAMAIS `generate()` — terminate, `kernel.command`, stdout), `null` ou méthode absente → `NOT_LIVE` ; `ctx.signal` lu paresseusement sur l'appel. `LiveCommandExecutor` = fonction + propriété `complete` (`findCommand(nom)?.complete(args, call)`) : Kernel.ts ne branche qu'UN objet. Contrat `command/readState.ts` (`ICommandResult`, `IReadStateContext`, publics) ; pilote `env` (`cli/env.ts#readEnvState` : `process.env` du SERVEUR, pas le disque ; `--help`/usage/`--example`/`--cwd` → `null` ; ~12 ms à chaud : le constat de dialecte passe par `checks/surface.ts#entityDialectFindings` — manifeste + `nodefony/entity/**` seuls, jugé sur l'env DÉCRIT —, jamais par le scan de sécurité entier `checkSurface`) ; `inspect` (`kernel/commands/InspectCommand.ts#Inspect.readState` : plan d'administration du serveur, producteur UNIQUE `Inspect.produce` partagé avec `generate` ; sans sujet/aide/option inconnue/argument de trop → `null` ; `--json` = part de contexte `environnement : …` PUIS part `application/json`). `card` (`CardCommand.ts#Card.readState` : la carte VIVANTE de `devkit.getCard()`, lu par son nom — `source: "runtime"`, modules CHARGÉS ; sans `devkit`, `--cwd`, aide ou option inconnue → `null`, la carte à froid en sous-processus). Commandes de MODULE servies en direct : `frontend:status` (état des hôtes Vite tenu par le serveur) et `security:user:list` (base déjà ouverte, `listPage` borné, `console.table` rendu en chaîne par une `Console` sur un `Writable`) — producteur UNIQUE avec `generate`, `parseArgs` strict, `null` sans service. Écartées : `orm:migrate:status` (socle `OrmMigrateCommand` qui écrit stdout/`exitCode`), `security:oauth:doctor` (réseau, délai de 5 s). Une seule ouverture ; la fermeture rendue retire l'écoute et abandonne les appels. Côté superviseur : `service/dev/liveRoute.ts#LiveCommandRoute` (`connect` = un `ServerPeer` par enfant, `crashed()`, `launcher(sousProcessus)` qui enveloppe le lanceur de l'invite ; repli par phase : attente `dev.ready` ≤ 10 s annulable, `crashed` → sous-processus sans attendre, SAUF commande `prompt: "requires-app"` (manifeste reçu au constructeur) → « essayez /nodefony doctor », code 69 — y compris crash pendant l'attente, délai 5 s (`RpcTimeoutError`) → dit puis sous-processus, `-32010` → refus qui nomme `npx nodefony …`, serveur mort → sous-processus) ; `LiveCommandRoute.completer()` (Tab : JAMAIS d'attente — pas prêt/crash/erreur/délai → `null`, le manifeste seul ; passé à `cliCommandAction`, qui ajoute les mots du serveur APRÈS ceux du manifeste, jamais pour une option ni le nom de commande) ; `service/dev/serverPeer.ts#ServerPeer` (disposé à `disconnect`, `complete` sous 1 s rebornée, `execute` sous 5 s, refus immédiat après fermeture, `onReady` une fois), aiguillé par `routeServerMessages` (`receiveRpc`). `DevSupervisor` ne fait que brancher (`#live`). Verrous : `tests/devLiveChannel.test.ts`, `tests/devLiveRoute.test.ts`, `tests/liveCommand.test.ts`, `tests/inspectLive.test.ts` (décor commun `tests/devLiveFakes.ts`). ⚠️ `types/IHeldServicesClient.ts` n'importe que `service/dev/heldChannel.ts` (feuille) : `IKernel` entre dans le graphe NAVIGATEUR (`tsconfigClient.json`) — un import de `devChannel` y faisait entrer le noyau entier (`startupScreen → Cli → Kernel`) et cassait `build:types`. Verrous : `tests/supervisorLink.test.ts` (Kernel, BootReporter, puis la classe devant hôte/canal fictifs — « sans superviseur : 0 listener, 0 envoi » prouvé par `process.listenerCount("message")` et `process.send` espionné).

**Cluster = `kernel/kernelCluster.ts`** (`KernelCluster`, feuille à l'exécution — imports de `./Kernel`/`./CliKernel` en `import type` —, COMPOSÉ : champ privé `clusterLink`, alloué au ctor car `setCli` lit déjà le rôle). SEUL propriétaire de `typeCluster`, `pid`, `workerId`, `worker` (accesseurs get/set sur le Kernel, mêmes types). `logEnv()` (bannière `SERVER` ; ⚠️ piège conservé : recopie `cli.runProfile` dans `kernel.runProfile` quand une CLI est attachée), `clusterIsMaster()`, `announceRole()` → `ClusterRole | null` (pid rafraîchi, branche morte `console && --json` conservée — `console` vaut toujours `false` —, bannière sauf `reporterOwnsHeader`/`quietBoot`) puis `join(role)` (worker : adopte `workerId`/`worker` ; fire `onCluster(role, kernel, process)` ; worker : `process.on("message")` UNE fois, filtre `nf:rt`/`nf:probe:snap`, relaie les messages de contrôle en `log INFO "IPC MESSAGE"` + `fire("onMessage")`). `Kernel.initCluster()` orchestre : `announceRole` → `flushPendingModuleAddLogs` (tampon RESTÉ au Kernel, sous la bannière) → `join`. `sendMessage(...)` = enveloppe `{type:"process:msg", data}` vers le parent via `process.send` (hors `nf-dev`). Hôte `IClusterHost` (`console`, `reporterOwnsHeader`, `cli`, `runProfile` ÉCRIT, `environment`, `appEnvironment`, `debug`, `fire`, `log`) ; `topology` (`isPrimary`/`isWorker`/`worker`) et `proc` (`pid`/`on`/`send`) INJECTABLES. Les messages du cluster (`kind`, `clusterMessage.ts`) et ceux du superviseur (`channel: "nf-dev"`) ne se fondent JAMAIS. Verrous : `tests/kernelCluster.test.ts` (Kernel primaire, puis la classe avec topologie worker injectée).

**Lifecycle flags** (ordre strict, jamais régressifs):

```
started → preRegistered → registered → booted → ready → postReady
```

- `preRegistered` : set après `onPreRegister` (avant `onRegister`)
- `registered` : set après `onRegister` (dans `preRegister()`)
- `booted` : set après `onBoot` (dans `boot()`)
- `ready` : set après `onReady` (dans `onReady()`)
- `postReady` : set après `onPostReady` (dans `onReady()`)

**`nodefony doctor` — `kernel/checks/`** (fast-path, zéro boot ; `--live` seul démarre) :

- `report.ts` = types + PEINTURE + helpers de mise en page (purs). `FAMILLES` est la source
  unique de l'ordre ; `SUBRULE_PARENT` (sous-règle → famille : `envCatalog`, `envTracked` → `readiness` ;
  `nodeSecurity` → `freshness`) = règles qui portent leur PROPRE état d'exécution sans compter comme familles → `COUNTED_FAMILIES` s'en dérive.
  🔴 Ne jamais réécrire ces listes en dur : le compteur du bilan, le filtre du sommaire et le
  dédoublonnage des sautés en dépendent tous les trois.
- `managerDrift.ts` = règle `package-manager` de `readiness` : le projet contredit-il SON
  gestionnaire (app passée de npm à pnpm/bun sans régénérer) ? Deux verrous, `node_modules` d'un
  autre outil (`.modules.yaml`/`.package-lock.json`/`.yarn-integrity` ; bun n'a pas de marqueur →
  jamais désigné), config ≠ verrou, module local sans `workspace:*` (pnpm/bun), `workspace:` sous
  npm/yarn 1 (`.yarnrc.yml` = yarn ≥ 2, toléré), `overrides`/`allowScripts` ignorés par pnpm,
  `overrides` sous yarn, `resolutions` sous npm. Muet sans verrou ni `packageManager` en config —
  sinon il jugerait le projet sur l'outil qui a lancé `doctor`. Les gestes d'installation de
  `readiness` parlent le gestionnaire du projet (`packageManagerCommandLines`).
- `runCheck.ts` = collecte (`collectDoctorReport`) + verdict (`renderDoctorReport`) + `usage`.
  Les sondes (ports, git) sont INJECTÉES comme verdicts `{supported, …}`, jamais mesurées dans
  la règle — sinon la branche qui compte n'est pas éprouvable.
- `renderReport.ts` = document PUR (largeur/couleur/instant injectés). Grille : item colonne 4,
  contenu colonne 7 (`ITEM`/`CORPS`). Ordre : en-tête → bandeau de verdict → ÉTAT → PROBLÈMES →
  NON CONTRÔLÉ → DERNIERS DÉMARRAGES → À FAIRE ENSUITE → bilan.
- Convention du GESTE : un message de contrôle porte `… → commande`. `splitAction` le détache,
  le rendu le pose sous un `▸` sans accents graves, et `nextActions` le dédoublonne. Un geste
  noyé dans la phrase n'apparaît NI sous le chevron NI dans la liste finale.
- `IExecution.onDemand` : NON DEMANDÉ (`--live`) ≠ EMPÊCHÉ. Seul l'empêchement pèse sur le code
  de sortie en mode strict ; les deux restent affichés (ni l'un ni l'autre n'est un quitus).

**Bilan de boot persisté** — `var/last-boot.json` (`checks/lastBoot.ts` = source
UNIQUE du nom, du chemin et de la forme ; écrivain Kernel, lecteur `check`) :

- `start()` = enveloppe MINCE autour de `startBoot()` : son seul rôle est
  `traceFatalBootFailure` au `catch` (`status:"failed"` + phase via
  `lastReachedPhase()` sur le bitmask `progress`). Les ~12 `catch` internes
  relancent — y répartir l'écriture donnerait 12 implémentations d'une règle.
- Succès : `writeBootSummary(report)` au point où le bilan est FIGÉ (après
  `captureBootServers` + `getBootReport()`, avant `onPostReady`) → `status:"ok"`
  - `bricksSkipped` (fail-soft AVEC raison), `bricksGated` (`policy`/`when`),
    warnings/errors, serveurs, remédiation.
- 🔴 **Rien n'est EFFACÉ sur un succès** : une commande console (`inspect`)
  démarre et réussit sans serveur ; effacer ferait disparaître le bilan d'un
  échec applicatif au premier `inspect` lancé pour le diagnostiquer.
- Lecture : `check` remonte à la racine de l'app (`findProjectRoot`) avant de
  lire, et l'ANNONCE si elle diffère du dossier de départ (`--cwd` déplace ce
  départ). Lu depuis `process.cwd()`, le bilan était introuvable dès qu'on
  lançait la commande dans un module — et l'absence se rendait « rien à
  signaler ». Même remontée dans `docsReader` du framework (`.ai/symbols.json`,
  `node_modules` hissés, docs du core, dépôt git).
- Écriture SYNCHRONE (chemin de mort du process) et best-effort — toute
  défaillance est avalée : une trace impossible à écrire ne doit pas masquer
  l'erreur de boot. Coût : 1 write par démarrage applicatif, hors hot path.
- ⚠️ `recordBootFailure(IBootFailure)` (existant) = échecs NON fatals d'un boot
  qui continue. Ne pas confondre avec `traceFatalBootFailure`.

> ⚠️ `booted=true` **précède** `captureBootServers()` (qui tourne dans `onReady`→`initServers`). Donc
> `booted:true` ≠ « serveurs prêts ». `getBootReport()` distingue `bootServers===null` (pas mesuré,
> boot en cours) de `[]` (mesuré, 0 serveur = vrai échec) via le flag `measured` → sinon `healthy`
> valait false pendant toute la montée des serveurs et `livez.degraded` criait « dégradé » à tort.

**Bilan de boot (`IBootReport`, vérité unique écran/log/Studio)** :

- `modulesSkipped` = **échecs fail-soft** (`IBootFailure`, `recordBootFailure`, lazy null) ≠
  `modulesGated` = **volontairement non chargés** (`IBootModuleGated`, gating `policy`/`when` de
  `resolveModuleEntries` + run allégé de `applyLightRun`, raison lisible, lazy null, reset à chaque
  résolution). Vocabulaire : fail-soft = « en échec », gating = « ignoré ». Lecture par module :
  `isModuleGated(nom)` (aussi sur `IKernel`).
- `warnings`/`errors` = journal du boot (comptage ring syslog : WARNING=sev 4, errors=sev 0-3 ;
  0–7). **Figés** dans `bootLogCounts` quand `postReady` passe true (après, le ring
  mélange boot et runtime) ; comptage à la volée avant.
- `open[]` (`resolveBootLinks` : origine https>http, hôte `openableHost` → bouclage/joker =
  `localhost`) + liens déclarés `reportBootLink({id,label,path})`. `notices[]` =
  `collectBootNotices` (SEULE impl) : `MODULE_FAILED` (fail-soft), `NOT_READY` (readiness, error
  si retient le trafic) + `reportBootNotice({code,level,message,fix})` des modules, triés
  error>warning>info, dédoublonnés code+message. Lazy (`null`). Notice/lien déclaré APRÈS
  `writeBootSummary` → `last-boot.json` réécrit (Vite finit après `onPostReady`) ; durée figée
  à la 1ʳᵉ écriture (`bootDurationMs`).
- Codes émis : `PROTECTED_RESOURCE_CLEARTEXT` (framework, `onKernelReady` — porte protégée en http hors
  boucle locale, aussi en WARNING au journal), `FIREWALL_PUBLIC_ROUTES` (security, `onKernelReady`), `JWT_ISSUER_PORT_NOT_SERVED`
  (security, `onServersReady` — émetteur local sur un port non servi, port glissé), `DB_SQLITE_FALLBACK`
  (drizzle), `REALTIME_LOCAL_ONLY`/`REALTIME_BACKPLANE_DOWN` (realtime),
  `FRONTEND_BUILD_FAILED`/`FRONTEND_PARTIAL` (frontend). Lien `studio` (studio).
- Rendu dev = `BootReporter` → `buildStartupView` → `renderStartupHuman` / `renderStartupPlain` /
  JSON (`service/dev/startupScreen.ts`, PUR). Mode = `resolveOutputMode` (`outputMode.ts`) :
  `--output` > `NF_OUTPUT` > `stdout` TTY ? human : plain — jamais deviné d'après une variable
  d'agent. `plain` garde le journal à l'écran (`--detach`/CI lisent `MODULE LOAD`/`CRITIC`) ;
  `json` : `STDERR_LOG_SINK` (syslog) dans serveur ET superviseur, `[dev]` et `Cli.blankLine`
  sur stderr → stdout = UNE ligne JSON par démarrage.
- Humain + TTY + hors `--debug` (`#animated`) : `CLEAR_SCREEN` (ED2, garde l'historique ;
  `RESET_SCREEN` = ED3, menu seulement) au splash ET au succès, puis `devHeader()` + bilan +
  bloc d'état `StatusLine` (`statusLine.ts`) : DERNIÈRES lignes écrites, effacées (`eraseBlock` :
  `\r ESC[2K` + `ESC[1A ESC[2K`×(N-1)) avant chaque écriture de stdout/stderr puis redessinées —
  jamais de zone DECSTBM (historique perdu, Windows Terminal, terminal cassé au kill -9). Bloc =
  marque du logo à gauche (`brandMark`, 6 lignes) + 1 info par ligne (`renderStatusBlock`) si
  ≥ 72 col. et ≥ 20 lignes, sinon UNE ligne (`renderStatusLine`, badge vidéo inverse `⬢ projet`
  jamais retiré, morceaux par priorité, `short` essayé avant de retirer). Contenu : mode, lien
  app, ÉTAT du démarrage, socket COMPLET du débogueur (`ws://127.0.0.1:9229/<id>`, réduit à
  `hôte:port` à l'étroit), codes des points à regarder, arrêt — JAMAIS l'adresse WS/WSS du
  serveur (elle reste au bilan et en `plain`, `open.websocket`).
  **Superviseur = SEUL écrivain du terminal** (ADR-0013 §1) en rendu humain + TTY + hors
  `--debug` (`DevSupervisor.#ownTerminal`) : serveur en `stdio: pipe` + `ipc`, sa sortie passe par
  `relayServerOutput` → `DevTerminal` (`service/dev/DevTerminal.ts`, surface inline : historique +
  barre redessinée en bas ; `ESC[2J` → `clear()`, `ESC[1G` → `\r`, séquence/UTF-8 coupés entre
  paquets reportés). Barre = `renderStatusBar` (UNE implémentation : `--no-watch`, inline, plein
  écran), nourrie par l'IPC `status-view` du serveur (`BootReporter`), seulement en phase `ready`
  - bilan. Ailleurs (`plain`, `json`, `--debug`, pas de TTY) : terminal HÉRITÉ, aucun relais.
    Verdict terminal transmis à l'enfant : `NF_DEV_TERMINAL` (+ `FORCE_COLOR` sauf
    `NO_COLOR`/`FORCE_COLOR` posés) par `relayedTerminalEnv` ; lu UNE fois par la porte
    `runtime/isTerminal.ts` (état dans `globalThis[Symbol.for("nodefony.terminalGate")]` —
    `bin/nodefony` embarque SA copie du module), puis retiré de l'env (les petits-enfants ne
    l'héritent pas). `terminalSize`/`onTerminalResize` ← IPC `resize`. Canal = `devChannel.ts`
    (union discriminée `{channel:"nf-dev",type}`, garde unique `isDevChannelMessage`).
    Verdict de fin = `onProcessEnded` (`devProcess.ts`) armé sur `close` (processus ET flux : la pile d'un crash
    arrive après `exit`), grâce 1 s après `exit` si un petit-enfant garde le tube.
    ⚠️ Arrêt : `DevCommand` retire les signaux du CLI (`releaseSignalListeners`, même geste que le
    master cluster) AVANT `supervisor.start()` — sinon le `terminate()` du CLI sort au même Ctrl+C
    et l'invite revient pendant qu'un serveur orphelin tient encore les ports.
    ⚠️ Signaux du superviseur = `installShutdownSignals` (`service/dev/shutdownSignals.ts`), JAMAIS
    `process.once` : sous `npm run dev` le SIGINT arrive 2× (groupe + relais npm, jusqu'à 1,5 s après) ;
    écouteur consommé → action par défaut → superviseur mort avant d'avoir tué le serveur (chef de
    son groupe) = orphelin sur les ports. Doublon < `DUPLICATE_SIGNAL_WINDOW_MS` (3 s) absorbé, insistance
    → `#forceShutdown` (SIGKILL de l'arbre via `#dyingChild`, puis exit 130). Deux `kill` collés ne
    reproduisent rien (libuv les fusionne) : le test relaie PENDANT l'arrêt.
    Bloc côté serveur (`StatusLine`, `--no-watch`) retiré sur SIGTERM/SIGINT/SIGHUP
    (`prependOnceListener`), `onTerminate` et `exit` en filets ; `release()` idempotent. Le
    défilement emporte la barre inline ; la barre figée pendant le défilement est le PLEIN ÉCRAN :
    DÉFAUT hors Windows (politique `FULLSCREEN_BY_DEFAULT`, `outputMode.ts`), opt-in sous Windows
    (`--ui` / `NF_DEV_UI=1` ; `--no-ui`, `NF_DEV_UI=0` l'interdisent partout ; `readDevUiRequest`
    rend `byDefault`), accordé seulement si le clavier est un terminal ET que la sonde répond
    (`probeTerminal`, `DevTerminal.ts` : DECRQM 2026 + `ESC[6n`, 500 ms, mode brut gardé) — sinon
    `inline`, DIT seulement si c'était demandé. Souris : même défaut (`readDevMouseRequest`).
    Agents : jamais devinés (cf `resolveOutputMode`) — `--no-ui` explicite, prescrit par le skill
    `nodefony-dev`. `DevTerminal({ fullscreen })` : écran alternatif, 1007
    TOUJOURS (molette → flèches), collage, mode brut ; souris CAPTÉE par défaut hors Windows,
    `--mouse` / `NF_DEV_MOUSE=1` sous Windows (`readDevMouseRequest` ; 1000+1002+1006, jamais 1003/1004 ; refusée sous
    Windows si Node < 24.2, `mouseCaptureBlocker`) ; `LEAVE_FULLSCREEN` coupe tous les modes, posés
    ou non ; images `renderFrame`→`diffFrameScrolled` (journal défilé par `DECSTBM`+`SU`/`SD`, option `paint` ; barre recomposée ne remesure que ses lignes changées, `StatusBarCache.fittedLine`) ≤ 1/16 ms, image entière sur `repaint()` (Ctrl+L, `SIGWINCH`, 1er geste après 2 s — écran effacé sans nous, aucun minuteur), UNE écriture, sortie
    synchronisée si vue ; foyers (`addFocus` en tête, `dispatch`) souris (si captée) puis défilement
    (↑↓ et molette captée 3 lignes/cran, PgUp/PgDn, Début, Fin — l'invite prendra Ctrl+P/Ctrl+N)
    puis global (Ctrl+C/Ctrl+D → `onQuit`
    = `#shutdown` : en mode brut ce sont des TOUCHES) ; `ESC[2J` → `floorSeq` ; `#shutdown` appelle
    `leaveFullscreen()` EN PREMIER (journal visible recopié dans l'historique du shell, suite
    `inline`). Restauration sur tous les chemins par `guardTerminal` (`runtime/terminalGuard.ts`,
    registre UNIQUE partagé avec le curseur de `progress.ts`, écouteurs de signal EN TÊTE).
    Défilement pur : `scrollAnchor`/`topAnchor`/`frameJournalRows` (`devFrame.ts`), haut mesuré
    sur la mise en page REMONTÉE (l'indicateur y prend une ligne).
    Sélection (souris captée) : `devSelection.ts` PUR, extrémités en (seq, colonne visible) —
    jamais d'écran ; `renderFrame` rend `origins` (entrée + colonne de départ de chaque ligne
    d'écran) et surligne (`invertColumns`, 7m reposé après chaque SGR) ; clic→cellule lu sur
    l'image AFFICHÉE (`#pointAt`), bord du journal = défilement auto 3 lignes/60 ms ; double clic
    mot (chemin/URL = 1 mot), triple ligne ; simple clic et Échap effacent. Copie au relâchement
    par l'option `copy` → `clipboard.ts` (`chooseClipboardRoutes` pur : SSH ⇒ OSC 52 seule, TMUX ⇒
    tampon tmux d'abord, puis pbcopy/wl-copy/xclip/xsel/PowerShell, OSC 52 en dernier ; « copié »
    sur code 0 seulement). Message passager APRÈS « ctrl+c arrêter », jamais à sa place. Aide :
    touche native par `nativeSelectionKey` (TERM_PROGRAM, aide seulement).
    Écran JUGÉ rendu : `tests/CliIntegration.test.ts`, bloc « écran de développement sous pseudo-terminal » (lot `test:boot` ; tout boot RÉEL de l'app du dépôt dans CE fichier : vitest parallélise les fichiers) — pseudo-terminal = commande
    `script` (util-linux/BSD, constatée ; entrée via `cat |` : BSD refuse un socket), rendu =
    `@xterm/headless` (devDependency). Capacité `pty` dans les gates ; Windows l'énonce.
    Symboles par `SCREEN_SYMBOLS[resolveBrandCharset(...)]` (règle du logo) : ASCII sur console
    Windows classique (ni ✓⚠ℹ⬢↻➜ ni braille du spinner).
- Modèle d'écran PUR (ADR-0013 §3, sans terminal, tout testable) : `runtime/textWidth.ts`
  (`visibleWidth` en COLONNES — graphèmes `Intl.Segmenter`, East Asian Width, émoji 2, combinant
  0, contrôles 0 ; ASCII imprimable compté sans segmenteur, morceau non ASCII découpé AVEC l'ASCII qui suit (`Prepend`) ; `fitToWidth`, `wrapToWidth` qui referme/rouvre la couleur ; SEULE règle de
  largeur, `fitStatus` s'en sert) · `runtime/CircularBuffer.ts` (seul anneau : `at(i)`/`shift()`
  O(1)) · `service/dev/devTranscript.ts` (`DevTranscript` : lignes par couple source/flux,
  découpe sur `Buffer` + `StringDecoder`, `\r` repart de zéro, 10 000 entrées ET 8 Mio, 16 Kio
  par entrée ; `ESC[2J` → `onClear` ; `sanitizeTerminalText` garde SGR/EL/OSC 8
  http·https·file) · `inputDecoder.ts` (`InputDecoder.feed` → `InputEvent[]`, toutes touches,
  collage = UN évènement tronqué au 1ᵉʳ `ESC[201~`, `flush()` après `ESCAPE_TIMEOUT_MS`) ·
  `devFrame.ts` (`renderFrame` → `rows` lignes ≤ `columns-1`, fenêtre ancrée `{seq, below}`,
  `FrameHeights` par largeur, `diffFrame`) · `terminalCapability.ts` (`ITerminalVerdict`,
  `NF_DEV_TERMINAL` relu PUR et tout-ou-rien, `TERMINAL_PROBE` = DECRQM 2026 puis position du
  curseur, sentinelle). Non exportés du barrel : le superviseur les importe en relatif.
  Rechargement : `NF_DEV_RELOAD=<n>` (`reloadCount`) posé par `DevSupervisor.#restart` → ligne
  `↻ Rechargé` + diff contre le `last-boot.json` précédent (`diffReload`), processus non relevés.
  Build de démarrage en échec → `NF_DEV_BUILD_ISSUE` → point `DEV_BUILD_INCOMPLETE` (survit à
  l'effacement). Rebuild à chaud : sortie CAPTURÉE (spinner), montrée en échec seulement, filtrée
  aux tâches turbo fautives (`failedTaskOutput`).
- Processus du bilan = `discoverDevProcesses({includeSelf:true})` + `splitByProject(…).mine`
  (même source que `nodefony status`), sauté au rechargement. `status --json` = `buildStatusJson`
  (`devStatusReport.ts`) : `DevStatusReport` + `boot` = `last-boot.json` + `source`
  (`running`/`previous`/`stopped`/`absent`, par pid).
- Canal prod = `logBootVerdict` (NOTICE/WARNING/CRITIC, inclut ignorés + journal).

**Politique d'échec de boot (`isBootErrorFatal`)** : fatal = `critical !== false` && (`production`
OU **`BootConfigurationError`**). `BootConfigurationError` (kernel/BootConfigurationError.ts, export
barrel) = erreur de CONFIGURATION explicite non honorable (infra déclarée injoignable, entité non
portée sur le dialecte) → fatale MÊME en dev (le fail-soft produirait un serveur « vivant » aux
briques durables mortes — login impossible, cause noyée en WARNING, vécu). Guard `is()` tolérant
cross-copies (name check). Le tag `critical=false` d'un module garde la main (jamais fatal).
⚠️ **Un hook NON TAGUÉ est traité comme CRITIQUE** — et `static critical` ne tague QUE les hooks de
classe (`setEvents`). Tout hook posé à la main (service d'un module, décorateur `@services` /
`@controllers`) doit passer par **`Module.hookKernel(event, fn)`**, qui pose `owner` + `critical` du
module. Sinon la promesse `critical = false` ne couvre pas ce hook (vécu : adapters ORM — une base
injoignable interrompait le boot en production malgré `Mongoose.critical = false`, journal
« (anonyme) »). Sentinelles : `KernelLifecycle.test.ts` (contrôle négatif inclus) +
`bootHookPolicy.test.ts` de drizzle et mongoose.

**Events bitmask** (`Events`, frozen, exporté):

```
onInit=1  onPreStart=2  onStart=4  onPreRegister=8  onRegister=16
onPreBoot=32  onBoot=64  onReady=128  onServersReady=256  onPostReady=512  onTerminate=1024  onDrain=2048
(clé `onDrain` insérée AVANT `onTerminate` : `lastReachedPhase` lit l'ordre des clés)
```

**`progress`**: bitmask OR cumulatif. Valeur init = `Events.onInit` (=1).

**`setCommandComplete(p)`** → `this.progress |= Events[name]`, retourne `isCommandComplete(p)`.
**`isCommandComplete(p)`** → `!!(this.progress & Events[command.kernelEvent])`. Toujours `false` si `this.command === null`.

**Constructor** `new Kernel(env, cli?, options?)`:

- Appelle `Nodefony.setKernel(this)` — **pollue le singleton global**.
- Initialise: container (depuis cli), `Injector`, interfaces réseau OS, fire `"onInit"`.
- `kernelDefaultOptions.events.nbListeners = 60`.

**Chaîne async** (chaque maillon appelle le suivant si `!setCommandComplete`):
`start()` → `preRegister()` → `boot()` → `onReady()` → `initServers()`

**setEnv(env)**: `"dev"|"development"` → `this.environment = "development"`. Sinon → `"production"`.
**setNodeEnv(env)**: side-effects `process.env.NODE_ENV`, `BABEL_ENV`, `NODE_DEBUG`.

**initializeLog()**: méthode publique du Kernel qui délègue à `KernelLogSetup.initialize()` (`logSetup`, créé au premier appel puis CONSERVÉ — voir ci-dessus). Ordre : reset des listeners syslog → démontage des transports du passage précédent → skip si `options.log.active` est faux (le démontage a lieu AVANT ce skip) → sink, tampon, couleur, drivers, seuil de sévérité, `NF__DEBUG` → `cli.initSyslog()` si une CLI est attachée, sinon `this.initSyslog()` (valeur rendue telle quelle).

**checkPath(p)**: absolu → tel quel. Relatif → `resolve(this.path, p)`. Falsy → `null`.

**readConfig(config?)**: sans arg → retourne `this.options` sans mutation. Avec → `extend(this.options, config)` (merge in-place).

**interfacesFilter(filters?)** (délégué à `KernelNetwork`) :

- Sans filtre, ou sans critère posé (`{}`, `{ condition: "||" }`) → `this.interfaces` brut (MÊME
  référence). Avec un critère → objet NEUF, TOUTES les interfaces présentes (tableaux vides compris),
  tableaux neufs.
- Seuls les critères POSÉS participent (`type` : `local` = `internal`, `external` sinon ; `family`).
  `condition` : `"&&"` (défaut, `"=="` en est l'alias) → chaque critère posé vrai ; `"||"` → un seul suffit.
- `getNetwork().external/local/ipv4/ipv6` = un critère chacun → garnis. `getFirstExternalInterface` =
  `external` + famille (défaut IPv4) en `&&`, première entrée dans l'ordre des interfaces.
- Bancs sur machine FICTIVE (`kernelNetwork.test.ts`) : jamais la carte réseau du poste (vert ou vide
  selon la machine).

**isConsole()**: `!runProfile.servers` (défensif : `false` si `runProfile` indéfini).
**isModule(cls)**: `isSubclassOf(cls, Module)`. **Throws TypeError** si `cls === null`.
**clusterIsMaster()**: délégué à `KernelCluster.clusterIsMaster()` (`isPrimary` de la topologie injectée, `node:cluster` par défaut).
**stats()**: `{ memory: process.memoryUsage() }`.
**memoryUsage(msg?, sev?)**: log RSS/heapTotal/heapUsed/external via `CliKernel.niceBytes()`.
**setDomain()**: `options.domain === "selectAuto"` → 1ère IP externe IPv4 ou `"localhost"`.
**sendMessage(msg, handle?, options?, cb?)**: délégué à `KernelCluster.sendMessage` — enveloppe héritée `{ type: "process:msg", data }` vers le PARENT (le primaire du cluster pour un worker), HORS canal `nf-dev` (autre pair, autre discriminant). Throws `process.send not found` sans canal IPC. 0 appelant dans le dépôt, publique (barrel via `Kernel`).
**terminate(code?)**: pose `terminationRequested` (getter public `isTerminating`, posé AVANT l'appel : `doTerminate` lance `onDrain` sans attendre) → `runShutdown` (ADR-0027) : `onDrain` (écouteurs ENSEMBLE, `allSettled`) puis `onTerminate` (du DERNIER inscrit au premier, un à la fois, `rawListeners` relu à chaque tour : inscription pendant la phase honorée, retrait aussi ; `Set` des déjà-appelés) ; écouteur qui lève/rejette = ERROR avec la phase + code 1, la phase CONTINUE (l'ancien `emitAsync` sortait au premier rejet) → `process.nextTick(() => CliKernel.quit(code))`, SAUF `ownsProcess === false` (noyau EMBARQUÉ dans un process qui n'est pas à lui — harnais de test) : les phases se déroulent, la promesse se résout, le process continue. Si `quit()` throw → `reject(e as Error)` (pas `reject(quit())`). Le `fireAsync` est bornée par la **deadline GLOBALE `options.shutdownDeadline`** (défaut `config/defaults.ts` 15 000 ms, fallback interne `DEFAULT_SHUTDOWN_DEADLINE` ; `0` = filet off) : `Promise.race` avec un timer `unref` → au-delà, log CRITIC nommant la phase (`ShutdownRun.phase`) + **sortie forcée code 1** (jamais de process zombie attendant le SIGKILL orchestrateur). Rejet du drain capturé AVANT le race (sinon unhandledRejection si la deadline gagne) ; erreur listener → code 1 (inchangé). Garder `shutdownDeadline` > somme des drains nominaux (WS 600 ms + `http.servers.*.shutdownTimeout` ≤ 5 s/serveur) et < grace period orchestrateur (30 s k8s).

**resolveAppEntry() / isTrunk()**: détection d'app SANS import spéculatif. `resolveAppEntry` (mémoïsée) lit le `package.json` de l'app : exige le signal d'identité **`nodefony` déclaré en deps/devDeps/peers OU installé (`node_modules/nodefony`, couvre le monorepo self-hosted)**, puis résout l'entrée = `main` (fallback legacy `dist/index.js` puis `index.js`) vérifiée par **existence fs**. L'unique import réel + validation (`export default` = `Module`, diagnostic `bootConfigError`) = `loadApp` (qui consomme la même entrée résolue, ainsi que l'import `env` et `validateAppConfig` legacy). `isTrunk` = wrapper (valeur `"typescript"|"javascript"` purement informative — seule la truthiness est consommée). ⚠️ JAMAIS conditionner la détection à un fichier SOURCE (`index.ts`) : une image de prod ne déploie que package.json+dist+node_modules (bug vécu : toute app compilée → wizard). Hors projet : wizard « create project » SEULEMENT si `isTTY` ; sinon (container/CI) CRITIC + `terminate(1)`.

**clean()**: `removeAllListeners() + this.modules = {}`. Ne jamais appeler directement en prod.

**isModule(subclass)**: signature `unknown` (pas `any`). Throws TypeError si `subclass === null`.

**Registre modules**:

- `addModule(Ctor, ...args)` → instancie, `modules[name] = mod`, appelle `mod.init(this)` si présente, sous `guardInitialize` (`Kernel.ts#Kernel.guardInitialize`).
- `getModule(name)` / `getModules()`.
- `addKernelService(Ctor, ...args)` → instancie directement sur container kernel (pas sur module).
- `loadModule(name, build?)` → `import(resolveModuleEntry(this.path, name))` + addModule.

### Run allégé d'une commande de module (ADR-0032)

- Déclaration = `package.json` du module, champ `nodefony` : `servesTraffic: true` (écarté du run
  allégé) + `loadAllModulesFor: [...]` (commandes dont le run charge TOUT, alias compris : toutes celles d'un
  module `servesTraffic`, celles qui servent du trafic, celles qui lisent ce que d'AUTRES modules
  apportent — sinon résultat amputé EN SILENCE, ex. `proxy:generate` sans statiques de studio). Analyse pure :
  `moduleGating.ts#parseRunManifest` ; règle pure : `moduleGating.ts#gateLightRun`.
- Déclencheur = le NOM demandé, seul fait sûr avant l'import : `CliKernel.dispatchModuleCommand`
  → `kernel.setRequestedModuleCommand(nom)` (jamais pour `help`). Intégrée / aide / serveur → rien.
- `loadModulesFromManifest` : `resolveModuleEntries` (policy/when) → `readManifestPackages`
  (UNE lecture `readModulePackage` par entrée, parallèle, sautée si < 2 entrées ET pas de commande
  de module) → `applyLightRun` → `assertStoreProvidersFirst` (sur les entrées gardées) → imports.
- Garde : après `parseAsync`, `kernel.assertLightRunFits()` — run allégé + commande résolue qui
  sert du trafic (`runWillServeTraffic`) → `BootConfigurationError` 78, message nommant le
  `package.json` du module porteur (`mod.commands[nom] === command`). Hors du `try` du dispatch :
  sinon lu comme « command not found ».
- Commande introuvable en run allégé → ERROR `lightRunNotFoundHint` (modules écartés) en plus.
- `doctor --env production` n'applique PAS le run allégé : il prédit un serveur.
- Gotcha : écarter un module retire son enregistrement, pas son code s'il est importé par un
  module chargé (l'app importe `@nodefony/frontend` pour son recenseur) — le gain se lit au banc.
- Preuves : `lightRun.test.ts` (pur), `lightRunBoot.test.ts` (binaire, paquets factices),
  `lightRunApp.test.ts` (app du dépôt dev+prod : écartés = déclarés, services gardés, 0 ERROR),
  `lightRunDeclarations.test.ts` (`loadAllModulesFor` ↔ `addCommand` des sources ; commande qui lit la table des modules au-delà
  du sien ⇒ déclarée, exceptions nommées avec raison).

### ⚠️ RÈGLE — un module se résout DEPUIS L'APP, jamais depuis le core

`resolveModuleEntry(appRoot, name)` (`kernel/resolveModuleEntry.ts`) : `createRequire(<app>/package.json).resolve(name)` → réécrite sous la FORME de la racine (`pathForm.ts#rebaseOnto` ; la racine elle-même = `Kernel.path`, cwd écrit comme le paquet chargé, `pathForm.ts#alignRootWithLoader` : la cible d'un lien de workspace garde la forme de l'installation, nom court 8.3 sous Windows → seconde copie de `nodefony`) → URL `file://` absolue ; repli sur le **spécificateur nu** si échec (paquet exports `import`-only, absent). Entrée CHEMIN (`isModulePath` : `./` `../` l'un ou l'autre séparateur, ou absolu) → `path.resolve(appRoot, name)` puis `main` du dossier ; `readModulePackage` lit alors `<chemin>/package.json` (pas de remontée par nom).

**Pourquoi** : un `import(name)` écrit dans le code du core est résolu par Node relativement au paquet `nodefony`. Dès que le core vit hors de l'arbre `node_modules` de l'app (`--link`, monorepo, pnpm, hoisting), un module LOCAL de l'app (workspace `modules/*`) est introuvable (« Cannot find package ») alors qu'il l'est parfaitement depuis l'app. Le repo self-hosted masque le défaut : tout y vit sous le même `node_modules`.

Spec figée par `src/tests/resolveModuleEntry.test.ts` (6 tests, dont la régression : résoudre depuis un dossier étranger → repli, depuis l'app → trouvé).

---

## Module (`Module.ts`)

**Purpose**: Unité fonctionnelle (ex-Bundle). `extends Service implements IModule`. Path propre, options, services, controllers.

**Constructor** `new Module(name, kernel, path, options)`:

- `setPath(path)` → résout vers répertoire
- `setEvents()` → wire hooks lifecycle
- ⚠️ watch runtime write-only RETIRÉ : plus de listener `onPostReady`/`Module.watch()`/`watcherService`. Dev = `DevSupervisor` (auto-restart, `src/service/dev/DevSupervisor.ts`) : parent spawn enfant `NF_DEV_CHILD=1` en **leader de groupe** (`detached`), watch backend (frontend exclu → HMR Vite intact), rebuild ciblé (script `build` standard → rolldown puis tsgo lancés par leur FICHIER, sans turbo ni `npm exec` — `directBuildPlan`/`resolveLocalBin`/`DIRECT_BINS` ; autre script → `turbo --filter=pkg...` ; app racine → rolldown), build de démarrage `turbo run build` lancé lui aussi par son fichier (`planBinInvocation` : la garde de gel #479 suit le BINAIRE, pas la voie), cycle UNIQUE `RestartCycle` (`service/dev/restartCycle.ts`) occupé du build jusqu'à l'écoute du serveur relancé (`#waitChildSettled`, borne `SWAP_SETTLE_MAX_MS`) — sauvegarde reçue pendant le cycle rejouée, build en échec compris ; jamais de build pendant que l'enfant importe `dist/` (`cleanDir` le vide), **group-kill** au restart (tue Vite, 0 orphelin) + attente ports libres (anti-EADDRINUSE) + retry crash borné (verdict d'une sortie non sollicitée = fonction PURE `service/dev/crashVerdict.ts#crashVerdict` ; le superviseur l'applique et reste seul à écrire le compteur de reprises ; un signal d'arrêt CAPTÉ par le serveur — qui sort alors en 0 — n'est visible que par son annonce sur le canal (`type: "signal"`, `supervisorLink.ts#SupervisorLink.announceStopSignal`, branché sur `"onSignal"` de la CLI) : sans elle, « code 0 » masque un `SIGTERM` venu d'ailleurs). Activé par `DevCommand`
- **Sourcemaps de dev** : `DevSupervisor` bâtit l'app avec `APP_DEV_BUILD_ARGS` (`rolldown -c … --sourcemap` — le drapeau CLI SURCHARGE le `sourcemap:false` de `nodefony/bundler`, donc les apps déjà générées en profitent) ; un `dist/index.js` sans `.map` est jugé périmé (rebâti). Lecture : `enableDevSourceMaps()` (`service/dev/sourceMaps.ts`, `module.setSourceMapsSupport`) dans `DevCommand.onKernelPreStart` — ⚠️ PAS `onKernelStart` : Node n'analyse que les fichiers chargés APRÈS l'activation, et `loadApp` (`Kernel.ts` entre `onPreStart` et `onStart`) importe l'app entre les deux. Couvre enfant supervisé ET `--no-watch`. Prod (`npm run build`, `production`) : ni maps ni lecture. `--no-watch` rebâtit aussi avant de booter (`DevSupervisor.ensureBuilt()`, même implémentation que l'enfant supervisé, appelée dans `onKernelPreStart` avant `loadApp`).
- **Débogueur de dev** : `nodefony debug` (`DebugCommand.ts`, sous-classe de `Dev` → `defaultInspect()` = 127.0.0.1:9229 ; `debug` = development pour `detectEnvironmentFromArgv` en PREMIER mot seulement, et `DETACHABLE`) ; sinon option de la COMMANDE `--inspect[-brk][=[hôte:]port]` (`service/dev/devInspector.ts` : `parseInspectArgs` pur + `openDevInspector` → `node:inspector.open`, capacité constatée), ouverte DANS le serveur à `onKernelPreStart` (enfant supervisé → rouverte à chaque restart ; `--no-watch` aussi). ⚠️ `NODE_OPTIONS=--inspect` ne marche PAS : `npx`/`npm`/superviseur, premiers process node de la chaîne, prennent le port. L'enfant supervisé reçoit `childExecArgv(process.execArgv)` (drapeaux node du superviseur, hors ceux qui tiennent un port). **Depuis le Deck** : verbe `/debug` (`service/dev/debugSession.ts#DebugSession`) → serveur relancé avec `--debug --inspect` (sauf débogueur déjà demandé), sortie qui TRANSITE par le terminal, mode qui survit aux rechargements ; sous `-d` le `BootReporter` relaie quand même `status-view` (`#relaysStatus`), sinon la barre reste sur « démarrage ». `--debug` tapé au shell = porte de secours HORS terminal (ADR-0013 §10).
- **Filtre du journal (Deck)** : `&mot -mot /regex/` dans l'invite, ou Ctrl+F sur invite VIDE (bande `devLogFilterBand.ts`, à la frappe ; Entrée garde, Échap rend l'ancien). Préfixe `PROMPT_FILTER_PREFIX` (`promptAction.ts`), intercepté dans `DevTerminal.#submit` AVANT les actions : pas d'écho, entre à l'historique. Casse intelligente (majuscule ⇒ exacte). `DevView.filtered` (`FilteredTranscript`, `null` par défaut) ; image ET sélection lisent `view.reader`, le compte des non-vues lit `view.transcript`. La vue garde des NUMÉROS (`Float64Array`), filtre les seules arrivées, revérifie (`indexOf`) si l'historique a perdu des lignes, refiltre tout s'il a grandi plus qu'arrivé (canal rejoint). Texte comparé = `visibleText` (`runtime/textWidth.ts`, seule règle de retrait des séquences).
- `options` : config du module, figée en profondeur à la fin de `onReady` (`freezeConfigTree`) — se complète au boot, jamais après

**setPath(p)**:

- `file://...` → fileURLToPath d'abord
- `basename(dirname(p)) === "dist"` → remonte 2 niveaux
- sinon → `dirname(p)` (1 niveau)
- Passer un path vers `package.json` → retourne son répertoire parent

**setEvents()**:

- `onKernelRegister` → `kernel.once("onRegister", fn.bind(this))`
- `onKernelBoot` → `kernel.once("onBoot", fn.bind(this))`
- `onKernelReady` → `kernel.once("onReady", fn.bind(this))`
- - `kernel.prependOnceListener("onPreBoot", ...)` → charge `package.json` + `readOverrideModuleConfig()`
- **CRITIQUE** : hooks = méthodes prototype (pas property initializers). `super()` tourne avant les initializers.
- Tous tagués `tagListener(fn, name, static critical)`.

**hookKernel(event, fn)**: pose un hook `once` AU NOM du module (owner + criticité), pour tout hook
hors `setEvents` — services (`this.module.hookKernel("onBoot", …)`), décorateurs `@services`
(`onPreBoot`) et `@controllers` (`onBoot`). Remplace `kernel.once(...)` nu, qui perdait la politique.

**Lifecycle hooks** (optionnels, méthodes prototype):

```typescript
async onKernelRegister(): Promise<this> { ... }
async onKernelBoot(): Promise<this> { ... }
async onKernelReady(): Promise<this> { ... }
async init?(kernel?: IKernel): Promise<this> { ... }
```

⚠️ `init`, PAS `initialize`. `initialize()` est le hook du **Controller** (appelé
sans argument à CHAQUE requête, `Resolver.ts#ControllerWithInitialize.initialize`) ; `init(owner)` est celui du
Module et du Service (une fois au démarrage, sous garde de boot). Deux cycles de
vie, deux noms.

**getMcpTools?(): IMcpTool[]** (optionnel, prototype) : outils que le module publie sur la porte MCP
de l'application. **Lu à la demande** par `collectMcpTools` (`@nodefony/ai`, `nodefony/mcp/tools.ts`) quand une
requête `tools/list`/`tools/call` arrive — jamais au boot, rien n'est enregistré. Pas
d'implémentation par défaut sur `Module` : une méthode rendant `[]` coûterait un appel par module et
par requête. Handlers = fermetures sur `this`. Écart (nom hors `^[a-zA-Z0-9_-]{1,64}$`, nom déjà
pris, handler absent, déclaration qui lève) → écarté + `onSkip`, jamais silencieux.

**readOverrideModuleConfig(deep?)**: keys `Module-<name>` dans `this.options` → `extend(mod.options, override)`. Warn si module inconnu.

**addService(Ctor, ...args)**: `Injector.instantiate(svc, this, ...args)` → container → `init(module)` si présente (`Module.ts#Module.init`), sous `guardServiceInitialize` quand un kernel est présent. L'injecteur CONSTRUIT seulement — il n'appelle aucun hook.

**getDependencies()**: `dependencies + peerDependencies` (PAS devDependencies). Pas de dedup — doublon possible si présent dans les deux.

**getPackageJson(cwd?)**: lit `${this.path}/package.json` via `loadJson()`.

**loadJson(url, cwd?)**: absolu → direct. Relatif → `resolve(cwd, url)`. Throws si JSON invalide ou fichier absent.

**addCommand(Ctor)**: sans `kernel` → throws `"Kernel not ready"` ; noyau SANS ligne de commande (`kernel.cli === null`, embarqué : harnais `@nodefony/framework/testing`) → rend `undefined`, commande non enregistrée (personne ne la lancera), sans lever — sinon aucun module ne chargeait.

**install(force?)** / **outdated()**: délèguent à `kernel.cli.packageManager`. Throws si pas de packageManager.

**getController(name)**: lookup dans `Module.controllers` (static). Throws si absent ou name falsy.

**log()**: surcharge → `msgid` défaut = `"MODULE ${this.name}"`.

**Static**: `Module.controllers` — registre partagé toutes instances.

---

## CliKernel (`CliKernel.ts`)

**Purpose**: CLI du framework. `extends Cli` (**PAS Kernel**). Pas de méthode `isConsole()`.

**Constructor** `new CliKernel(environment?)`:

- `super("NODEFONY", cliOptions)` → enregistre `-v/--version` automatiquement.
- **Ne pas appeler** `setCommandVersion()` à nouveau → throws "Cannot add option '-v, --version'".
- `this.runProfile = {servers:false,lifetime:"oneshot",interactive:false}` (défaut console).
- `this.packageManager = this.pnpm` (défaut).

**setPackageManager(mgr?, dir?)**: délègue à `resolvePackageManager` (`cli/packageManager.ts`, SEULE décision) : config > verrou de `dir` (`pnpm-lock.yaml`/`yarn.lock`/`bun.lock[b]`/`package-lock.json`) > `npm_config_user_agent` > npm. `bun` a son lanceur (plus de repli muet). Kernel passe `this.path`. Config SANS défaut (`defaults.ts`) : un défaut posé masquerait le verrou.

**setRunProfile(profile)**: pose `IRunProfile {servers,lifetime,interactive,externalServices,schemaWork?}` (`kernel/runProfile.ts`, ex `setType`) ; recopié dans `kernel.runProfile` à `onStart`. `isConsole()`=`!servers`. Ne pilote PAS le montage serveur (= `kernelEvent`+`HttpKernel`) ni le park. Cf `project_kernel_runmodes_introspection`.

**addCommand(Ctor)**: instancie, stocke `commands[name]`, enregistre dans commander.

- Type exporté: `CommandConstructor = new (cli: CliKernel) => Command`.

**parseCommand(argv?)** / **parseCommandAsync(argv?)**: délèguent à `commander.parse/parseAsync`.

**initSyslog(env?, debug?, opts?)**:

- Sans `this.kernel` → `super.initSyslog()`
- Avec kernel: severity `[0..6]`. debug → +7. SERVER+dev → +4,5.
- `commander.opts().json` → return immédiat (mode silencieux JSON).
- `Syslog.formatDebug(debug)` → ajoute condition `msgid` si objet.

**terminate(code?)**: avec kernel → `kernel.terminate(code)`. Sans → `super.terminate(code, quiet)`.

**start(options?)**: crée `Kernel`, ajoute 9 commandes (Start/Dev/Build/Prod/**Cluster**/Install/Outdated/**Status**/**Stop**), configure Commander, `parseAsync()` + `kernel.start()`. (Pm2/Kill retirées — C6 retrait PM2 ; staging retirée.)

**`Status`/`Stop` = commandes SYSTÈME « standalone »** (`nodefony status`/`stop`): outillage de process PUR, **interceptées par le fast-path de `CliKernel.start`** (`isStandaloneDevCommand`/`runStandaloneDevCommand`, `service/dev/devStatusReport.ts`) AVANT tout boot kernel → **marchent HORS trunk** (de n'importe où), insensibles au dist, sans effet de bord (pas de singleton pollué, pas de fallback « create project »). `StatusCommand`/`StopCommand` ne servent qu'au help (leur `generate()` = filet). Helpers `service/dev/devProcess.ts` (PARTAGÉ avec DevSupervisor : `devSupervisorPidFile`/`defaultDevPorts` anti-divergence). **Vérité = `ps`, pas le pidfile** (PID recyclé). `discoverDevProcesses()` = `ps -A` sous **`LC_ALL=C`** (⚠️ piège vécu : `%CPU` virgule décimale FR cassait la détection) → `parsePsRow` pur, s'auto-exclut. **MULTI-MODE** : `classify` reconnaît les 3 runtimes par leur `process.title` et attache un champ **`mode: "dev"|"prod"|"cluster"`** → dev `nodefony-dev-supervisor`/`-server`/`-vite[…]` · prod `nodefony server` (mono) · cluster `nodefony master [cluster Nw]` + `nodefony worker N [cluster]`. ⚠️ Le titre est **ANCRÉ EN TÊTE** (`startsWith` sur la commande trimée), jamais cherché dedans : poser un `process.title` REMPLACE l'argv, donc `ps` rend le titre SEUL. Un `includes` classait `tail -f /dev/null nodefony server` comme serveur prod — et `stop --all`, qui ne filtre par aucun projet, l'aurait TUÉ. Contrepartie assumée : la fenêtre PRÉ-titre d'un boot (`npm exec nodefony development`) n'est pas détectée — mieux vaut manquer un process de 200 ms que tuer celui d'autrui. Helpers purs : `detectRuntimeMode` (priorité dev>cluster>prod), `runtimeModes` (Set, Vite exclu), `findRuntimeConflict(procs, intended)` (process principaux d'un AUTRE mode = collision). **status** (`devStatusReport.ts` `runStatusReport`): libellé selon le mode (`Nodefony dev|production|cluster`), tableau ANSI colonne RÔLE dynamique (détail bundles Vite / `Nw` master / `#id` worker en 2ᵉ ligne) + synthèse adaptative (segments non-nuls) + warnings fail-loud conscients du mode (cohabitation multi-runtime, pidfile périmé, orphelins **dev**, empilement ; workers cluster ≠ empilement). **stop --all** exige une **SECONDE preuve indépendante du titre** (`scopeAllToNodefonyProjects`, PURE/injectable) : le process travaille dans un projet Nodefony (`isNodefonyProjectDir` sur son cwd ou un ancêtre — cas Vite) ; cwd illisible ⇒ épargné. Les écartés sont NOMMÉS. Sans projet de référence, le titre serait le seul rempart d'un `kill -9` trans-projets. **stop** (`devStop.ts` `runStopReport`): arrête **tout** runtime — group-kill des « racines » (`signalProcessGroup` `-pid` → emporte enfant+Vite, ou master→workers ; SIGTERM déclenche le graceful shutdown du ClusterManager) SIGTERM→SIGKILL + attente ports libres + `clearSupervisorPidFile` ; idempotent. **CIBLE EXPLICITE `stop <nom|chemin>`** (`devProjects.ts`, PUR) : `buildProjectTable` compose les projets vivants (nom = `package.json#name`, repli sur le dossier avec `nameSource` CONSTATÉ) et `resolveProjectTarget` n'accepte qu'UNE correspondance exacte — 0 ⇒ `inconnu`, ≥ 2 ⇒ `ambigu`, les deux REFUSENT (exit `1`, rien n'est tué) : un arrêt est irréversible, « le plus proche » tuerait le mauvais serveur sur une faute de frappe. Résolue, la cible ne fait que SUBSTITUER sa racine au cwd — une seule mécanique d'arrêt. `--all` + cible = contradiction refusée. ⚠️ Le fast-path court AVANT commander : la ligne se lit sur `process.argv` (`parseStandaloneArgs`, qui REFUSE toute option ou tout argument qu’elle ne déclare pas — `status -y` sort 64), et `runStandaloneDevCommand` rend désormais le CODE que `CliKernel` propage — un `stop` qui n'a pas compris sa cible ne doit pas sortir 0. **status** affiche la même table (`formatProjectTable`) UNIQUEMENT s'il existe un projet étranger, et elle reste HORS de `DevStatusReport` : ce rapport est le contrat du data plane, et nommer les projets coûte un `package.json` par voisin que la console d'admin n'a pas demandé. **GARDES anti-collision** (fail-loud, exit `SysExit.UNAVAILABLE`, JAMAIS de kill cross-mode auto) : `service/dev/singleInstance.ts#SingleInstanceLock.claim` (verrou du superviseur) ne tue que les résiduels `mode==="dev"` et refuse de démarrer sur un prod/cluster ; `launchTopology`/`assertNoConflictingRuntime` (`runtimeLauncher.ts`) refuse prod/cluster sur un autre runtime préexistant.

### Ports : le state file runtime (multi-app)

Depuis `servers.portPolicy: "auto"` (défaut dev, cf `@nodefony/http/MEMORY.md`), **le port d'écoute n'est plus une certitude** : un port occupé fait glisser le serveur (5151 → 5153). Tout l'outillage process sondait `[5151, 5152]` **en dur** → il serait devenu aveugle.

- **Canal** : `runtimeStateFile(cwd)` = `<runtimeStateDir>/runtime.json` ; `runtimeStateDir` = `node_modules/.cache/nodefony/` (à côté du pidfile), ou `NF_RUNTIME_STATE_DIR` — la suite e2e y publie son état À PART pour tourner à côté du serveur de dev (readiness.json suit ; pidfile et verrou du superviseur NE suivent PAS). `launchPorts` : un `0` déclaré ne convoite aucun port. Le serveur PUBLIE (`writeRuntimeState`, appelé par `@nodefony/http` après le listen) `{pid, ports, desiredPorts, ts}` ; `status`/`stop`/readiness LISENT (`readRuntimeState`). Best-effort : un échec d'écriture ne fait jamais tomber un serveur qui écoute.
- **`defaultDevPorts(cwd, env?)` — ordre de vérité** : `NF_DEV_PORTS` (l'opérateur gagne toujours) > **state file** (les ports RÉELS) > `NF_PORT`/`NF_PORT_HTTPS` déclarés (jamais l'alias `PORT`) > `[5151, 5152]` (convention, 1ᵉʳ boot). ⚠️ prend un `cwd` (le state file est PAR PROJET) ET un `env` : un diagnostic qui vise une AUTRE app que celle du processus passe `appEnvironment(root)` (`checks/projectScope.ts`) — `process.env` porte le `.env` du dossier où la commande a été tapée (rien depuis un sous-dossier, celui d'un voisin avec `--cwd` ou en fin de `create app`). Même règle pour la sonde d'infra et `buildProjectEnvReport`.
- Un state file dont le **process est mort** est ignoré ET purgé (sinon `status` sonderait les ports d'hier).
- **Ports du superviseur** (`service/dev/serverPorts.ts#ServerPortWatch`, détenu par `DevSupervisor`, seul propriétaire des relevés) : `ports` est un **getter** (jamais figé au ctor) ; `#observedPorts` retient les ports de l'enfant (au restart il est mort + son state file purgé, mais il faut attendre que SES ports se libèrent, sinon il en prendrait de nouveaux à chaque reload → onglet navigateur cassé). `#foreignHeldPorts` = ports d'un AUTRE projet : ni attendus (ils ne se libéreront pas), ni pris pour une readiness.
- ⚠️ **Readiness et faux positif** : « un port écoute » ne prouve RIEN quand un autre projet tient les ports par défaut — ce serait SON serveur. `ServerPortWatch.anyPortListening` (et `launchDetached`) exigent alors le **state file** (seule preuve que c'est notre enfant). Sinon → pas prêt.
- ⚠️ **Les drapeaux `node` du LANCEUR suivent le child détaché** (`childExecArgv`, `detachedStart.ts`) — sauf ceux qui TIENNENT un port (`--inspect*`, `--debug*`) : le parent est encore vivant pendant que l'enfant démarre (il attend sa readiness), et hériter le même port d'inspection tue l'enfant sur une adresse déjà prise. Sans cette propagation, `node --expose-gc bin/nodefony production --detach` rendait un serveur SANS `--expose-gc` — toute sonde mémoire y devenait un no-op muet, et un banc mesurait le déchet en attente de collecte au lieu du heap retenu.
- **Registre de DISPONIBILITÉ** (`readinessRegistry.ts` + `Kernel.setReadiness/clearReadiness/readinessBlocked/readinessReport`) : un composant qui a un état d'amorçage (schéma de base en retard, cache froid, service tiers muet) RETIENT la mise en service. `/readyz` rend 503 tant qu'un contributeur répond `false` ; `/livez` reste 200 — un état EXTERNE ne se répare pas en redémarrant le process, et un `livez` qui tomberait déclencherait une cascade de redémarrages. **Le verdict est DÉJÀ calculé** : la sonde lit un entier, elle ne déclenche aucune vérification (une sonde qui interroge une base tombe avec elle) ; le contributeur le repose à son rythme, et le pod redevient disponible SEUL — sans redéploiement. **Lazy** : le registre est `null` tant que personne ne s'inscrit et REDEVIENT `null` quand le dernier se retire (la sonde est sur le chemin le plus chaud). Idempotent par nom (un même nom = une voix), un seul non-prêt suffit à retenir. Journal (`KernelReadinessPublisher.logFlip`) : CRITIC à la bascule, avec les noms et les raisons — le corps de la sonde, lui, reste une constante pré-allouée. **Une seule vérité** : `livez.ready` (data plane) vaut `booted && readinessBlocked === 0` et publie `readinessBlocked` ; `nodefony status` affiche une ligne `disponibilité` (sondée via `probeReadiness`, jamais sur un port tenu par un AUTRE projet). **Et il NOMME ce qui retient** : le noyau (via `KernelReadinessPublisher.publish`) publie `{pid, contributors, ts}` dans `node_modules/.cache/nodefony/readiness.json` (`writeReadinessState`, à côté du pidfile et de `runtime.json`), `status` le lit (`readReadinessState`). 🔴 **Fichier et non sonde** : `livez` ne rend les noms qu'à un appelant authentifié — la gradation est délibérée (compte public, noms réservés) et `status` interroge en anonyme ; le système de fichiers EST la frontière « local », meilleure qu'une adresse d'appel (un conteneur voisin présente la boucle locale), et il répond quand la boucle d'événements ne répond plus. Écriture **seulement si la signature de l'état change** (un contributeur qui repose le même verdict toutes les 15 s ne touche pas le disque), effacement quand le dernier contributeur part, best-effort partout (FS en lecture seule → on retombe sur le compte). 🔴 **Deux sources doivent CONCORDER pour nommer** (`withBlockedBy`) : le compte vient du runtime interrogé à l'instant, le détail d'un fichier qui peut avoir un cycle de retard — s'ils divergent, on garde le compte nu, un nom faux envoyant chercher une cause déjà levée. ⚠️ Ne pas confondre avec `extractSkippedModules`, qui contourne la même gradation en relisant le JOURNAL : là c'est légitime (un module écarté est un fait de BOOT, écrit une fois et toujours dans le journal récent) ; la disponibilité est un état VIVANT qui dure des heures — un journal qui a tourné ne le dirait plus. Le CODE HTTP de `livez`, lui, reste piloté par le seul `booted` : il sert la chaîne de démarrage (`probeBootDegraded`), et un pod volontairement retenu est bel et bien DÉMARRÉ.
- ⚠️ **Readiness ≠ application ENTIÈRE** : des ports qui écoutent ne disent pas que les modules du manifeste sont là. Un module qui ne charge pas est écarté en **fail-soft** (`Kernel.loadModulesFromManifest` — sans quoi un module en masquerait N), le boot poursuit, et TOUTES les routes de ce module rendent 404. Verdict = `service/dev/bootVerdict.ts`, **implémentation UNIQUE** appelée par `DevSupervisor` ET `launchDetached` : `probeBootDegraded` interroge `/nodefony/kernel/api/livez` en boucle locale (OBSERVATION externe, jamais une IPC) et rend `true`/`false`/`"booting"`/`"unreachable"` ; `waitBootVerdict` **attend** `booting` (course port-up/boot) mais **rend la main aussitôt** sur `unreachable` (sans quoi toute app sans route de santé en clair paierait la fenêtre entière à chaque démarrage). `launchDetached` REFUSE la readiness sur un boot dégradé (`SysExit.UNAVAILABLE` + arrêt de l'ARBRE par `abortDetachedRuntime` : `processSubtree` + `terminateDevProcesses`, comme `stop` — un group-kill seul laissait orphelin le serveur que le superviseur lance dans SON groupe), et **NOMME** les modules écartés via `extractSkippedModules` (relecture du journal — `livez` ne les nomme qu'à un appelant authentifié, et une sonde de démarrage n'a pas d'identité). Échappatoire ÉCRITE : `--allow-degraded`. Une sonde muette ne conclut rien : ni blocage, ni certificat de bonne santé.
- **Cross-projet n'est plus un refus** : le superviseur INFORME (l'enfant glissera) au lieu d'`exit(UNAVAILABLE)`. Le refus subsiste pour un doublon **du même projet** (single-instance, `mine`). En `portPolicy: "strict"`, c'est l'enfant qui échoue au bind — le seul endroit qui SAIT.
- **Warnings `status` scopés au PROJET** (`splitByProject`) : 2 apps en parallèle est NORMAL ; le compte global criait « empilement anormal » sur le cas nominal.
- **`stop`** lit ses ports AVANT le kill (après, le state file est purgé → il aurait rapporté les ports du VOISIN comme « encore occupés » sur un arrêt impeccable) puis `clearRuntimeState`.
- Banc : `src/tests/devProcess.test.ts` (state file : aller-retour, purge process mort, priorité env, corruption, isolation par projet).

## Cluster (mode multi-process sans PM2 — Phases 2+3)

> `service/cluster/` (core). Refonte « beaucoup mieux » de `StagingCommand` (legacy `os.cpus()` + 0 respawn). Vision : mémoire IA `project_cluster_backplane_vision`.

**`ClusterCommand`** (`nodefony cluster`, alias aucun, `kernelEvent:"onStart"`, `--workers N`) : master (`cluster.isPrimary`) → pose `process.env.NF_CLUSTER="1"` (héritage au fork) + crée le **`ClusterRelay`** (gateway) + `cluster.on("fork"→attach / "exit"→detach)` (couvre forks initiaux ET respawns, attaché AVANT `manager.start()`) + `ClusterManager.start()+installSignalHandlers()` (0 HTTP) ; worker → `new Kernel().start()`. `onKernelStart` (via `launchTopology`) : mono/worker → profil serveur `setRunProfile({servers:true,lifetime:"longrunning"})` ; **master reste console** (park) ; env production + `NF_MODE_START="cluster"`.

**Backplane IPC (Phase 3 — master-gateway).** Protocole de fil `clusterMessage.ts` (core) : `CLUSTER_RT_KIND="nf:rt"` + `isClusterMessage()` (UNE source du tag, le framework l'importe via `"nodefony"` → 0 magic-string dupliqué). **`ClusterRelay`** (core, master) : routeur de messages OPAQUES — reçoit une publication realtime d'un worker, la rebroadcast aux AUTRES (`#route` exclut la source = anti-echo de routage) ; ignore les autres kinds (sondes Phase 4 = agrégées ailleurs) + malformés ; seam `IRelayWorker`{id,send,onMessage} → routage testé sans forker (11 tests `ClusterRelay.test.ts`). 0 dépendance `@nodefony/framework` (respect framework→core). Côté worker : `ClusterBackplane` (framework) branché sur le hub par le module `Framework` à `onCluster("WORKER")` (gardé `NF_CLUSTER`). `KernelCluster.join("WORKER")` (corps d'`initCluster`, `kernel/kernelCluster.ts`) : `process.on("message")` **filtre les rt** (consommés par le backplane → ni log ni re-fire, anti-flood) ; ne re-fire `onMessage` que pour les messages de contrôle. **Bench fil IPC** : `.claude/skills/nodefony-load-test/scripts/cluster-ipc.mjs` (fork réel, mesuré : ~300k publishes/s @256B, fan-out sature le master @4KB×7sub ~176 MB/s, RTT 4-sauts p50 0.40 ms).

**`resolveWorkerCount(opts)`** (`cpuQuota.ts`, PUR) : ordre = (1) `--workers N` explicite, **non borné** (harnais backplane : sur-souscrire OK) → (2) quota cgroup arrondi, borné par `availableParallelism` → (3) `os.availableParallelism()`. Toujours `>= 1`. **`readCgroupCpuQuota(read)`** : v2 `cpu.max` (`"max"`=null) → v1 `cfs_quota/period` (`-1`=null). LE fix du bug conteneur (`os.cpus()` lit l'hôte, ignore cgroup).

**`ClusterManager`** (master-only, hors hot path request) : fork N, worker sorti en **78** (`SysExit.CONFIG`) → **AUCUNE relance**, `shutdown()` du cluster et master sort en 78 (une faute de config ne se répare pas en relançant) ; sinon **respawn backoff** (`computeBackoff`= base·2^(n-1) capé ; reset si worker vit ≥ `stableMs`), **graceful shutdown** (`shutdown()` : SIGTERM tous → SIGKILL survivants après `shutdownTimeoutMs` → `exit`). Tout seam injecté (`IClusterRuntime`/`ClusterScheduler`/`exit`/`log`) → state machine testée sans forker (30 tests `ClusterManager.test.ts`+`cpuQuota.test.ts`). `installSignalHandlers()` : `removeAllListeners(SIGTERM/SIGINT)` (le master prend la main : sinon `Cli.handleSignals`→`terminate()` tuerait le master avant drain). Seam IPC Phase 3 (ClusterBackplane) = `Kernel.initCluster` → `KernelCluster.join` (`onCluster`/`onMessage` worker déjà câblés).

**ICliKernel** (`src/types/ICliKernel.ts`): interface minimale pour `Kernel.ts` — évite import circulaire. Propriétés: `commander`, `environment`, `type`, `debug`, `pid`. Méthodes: `setProcessTitle`, `showBanner`, `blankLine`, `clear`, `parseCommandAsync`, `runCommandAsync`, `setPackageManager`, `setCommandVersion`, `initSyslog`.

**niceBytes(n)** (static hérité Cli): `1024` → `"1.0 KB"`, `10240` → `"10 KB"`. Règle: `n >= 10 || l < 1 ? 0 décimales : 1`.

---

---

## Injector + Decorators DI

> Détail complet dans [`injector/MEMORY.md`](injector/MEMORY.md).

**Résumé clés** :

- Registre statique `injectables: Record<string, Ctor>` — global, partagé
- `@injectable` → register + scope. `@Inject("nom")` → param ctor. Le TYPE ne résout rien (ADR-0018).
- `instantiate` → `_instantiateWithStack(Ctor, [], args)` — circular detection ; paramètre non nommé = arg positionnel
- Stack par valeur `[...stack, name]` — async-safe. Singleton dans kernel.get() → court-circuit.
- `inject:services` sur **constructeur**, sparse par position. Sans syntaxe de décorateur : `Inject("X")(Cls, undefined, 0)`.

**Chargement modules** : `config.modules` (manifeste ordonné) → Kernel `resolveModules()`/`loadModulesFromManifest()` à `onPreRegister` (décorateur `@modules` RETIRÉ). Cf `project_module_loading_architecture`.

**Decorators module** (`@services`/`@entities`) :

- `@services` → `onPreBoot` → addService|loadService (ordre RECALCULÉ, cf ci-dessous)
  - **Échec d'un service → politique de criticité du boot** (`Module.handleServiceBootError` →
    `Kernel.serviceBootErrorFatal` → `isBootErrorFatal`) : **fatal en production** (ou
    `BootConfigurationError`), **fail-soft ANNONCÉ** ailleurs (agrégé au BootReport → « boot
    DÉGRADÉ »). ⚠️ Le `catch` se contentait de `log(e,"ERROR")` : l'échec n'atteignait ni la
    politique (jamais fatal, même en PROD → pod amputé qui se dit sain) ni le BootReport (boot
    cassé affiché « UP »). Un service qu'on ne peut pas CONSTRUIRE suit la règle de celui qu'on ne
    peut pas INITIALISER — on gardait `init`, pas le `new`.
  - ✅ **L'ordre de la liste NE COMPTE PLUS** : `orderServicesByDependencies` (`injector/serviceOrder.ts`)
    trie par dépendances déclarées (`inject:services`, noms `@Inject` seuls) AVANT d'instancier.
    Tri **STABLE** → une liste déjà correcte sort inchangée ; cycle → erreur qui NOMME le cycle ;
    les chemins `string` (deps inconnaissables sans charger) et les ctors hors registre gardent leur
    position. Avant : `HttpKernel` descendu de 3 lignes dans `http/index.ts#nodefony` → 499
    « sessionService not found » sur chaque requête.
    **Entre modules** : `injector/declaredServices.ts#DeclaredServices` (WeakMap par kernel, rempli au
    constructeur du mixin) construit d'abord la dépendance déclarée ailleurs, par SON module ; déjà
    commencée → laissée (cycle nommé par l'injecteur). `Module.moveServicesLast()` (appelé par
    `Kernel.boot` sur l'app) : services de l'app après ceux des modules. Entrée `string` : prépare ses
    dépendances dans `loadService`, mais ne peut pas être réclamée avant son tour.
    ⚠️ **Le tri ne sauve QUE les services dont le nom round-trippe** (`@injectable` == clé `super()`,
    cas de `HttpKernel`) : un `super("probeDep")` sous `@injectable()` → `"ProbeDep"` reste
    irrésoluble malgré un ordre correct (dette des noms, cf `injector/MEMORY.md`).
- `@entities` → `onBoot` → addEntity|loadEntity
- `prependOnceListener` (setEvents) toujours index 0 avant `once` (@services/@entities)

**Avancement** : les **tickets** (hors ligne : `.ai/BOARD.md`, généré) — jamais ici (un MEMORY décrit ce que le code FAIT).

## adminPlane (`adminPlane/`) — porte UNIQUE du plan d'administration

`executeAdmin.ts` : `executeAdminEndpoint({endpoint, request, requiredRole, gate, onServerError?})`
→ `{status, headers?, body}`. Ordre FIXE : RBAC → porte → handler → normalisation → traduction.
Aucun transport, aucun conteneur. Les appelants ne diffèrent que par la RÉSOLUTION de l'endpoint.

- `AdminApiController.runAdmin` (framework) résout par **nom de route** (Router) puis délègue.
- `callAdminEndpoint` (`inspect/adminSubjects.ts`) résout par **namespace + chemin** puis délègue.
  Consommateurs : commande `inspect`, catalogue MCP (`@nodefony/devkit`, `nodefony/mcp/tools.ts`).
- `INSPECT_SUBJECTS` (`inspect/adminSubjects.ts`) = **source unique** des sujets : la commande, le
  serveur MCP (`enum` + description dérivés) et le menu de démarrage la lisent, aucun n'en tient
  copie. Trois champs facultatifs par sujet : `param` (segment de chemin OBLIGATOIRE — absent ⇒
  `missing-target`), `filter` (filtre FACULTATIF passé en **query** — c'est le seul endroit où une
  valeur peut porter un `/`, un nom de paquet occuperait deux segments d'URL), `render: "cards"`
  (le sujet DIT comment il se lit : fiches quand la valeur utile est une phrase, sinon tableau —
  la commande ne connaît aucun sujet par son nom).
- `adminRbac.ts` : `isAdminGranted(roles, requiredRole)` (pure, fail-closed) ·
  `resolveAdminRole(endpoint)` = `public ? "" : (role ?? ADMIN_DEFAULT_ROLE)` — la règle est ICI,
  le broker l'appelle.

Règles :

- **Le corps d'un refus appartient au producteur, jamais à la porte.** Un 404 « section inconnue »
  joint le plan de la page ; le résumer en « introuvable » fait conclure que la page n'existe pas.
  `InspectResult.body` le porte ; MCP (`mcpAdminFailure`, borné 4 ko) et CLI `inspect` le rendent.
- **Panne ≠ refus.** Un handler qui lève est notifié par `onServerError` — ne pas le deviner depuis
  un 500, qu'un producteur peut rendre lui-même. Une 4xx portée par `nodefonyError` est une faute
  du CLIENT : restituée telle quelle, jamais journalisée.
- `gate: null` est un CHOIX écrit (lectures seules), pas un paramètre omis. L'idempotence vit au
  framework (`idempotency.ts`) : son second consommateur est le seam `Resolver`/`@Idempotent`.
- **L'identité se PRÉSENTE** (`IAdminCaller` : `user`, `roles`, `label`), elle n'est plus fabriquée.
  `localOperatorCaller()` pour une commande locale (qui la lance possède déjà le processus) ;
  `adminCallerFromMcp` pour la porte MCP. Le 3ᵉ paramètre de `callAdminEndpoint` est OBLIGATOIRE :
  le compilateur force chaque porte à dire au nom de qui elle appelle.
- **Rôle ∧ scope, et les deux bornes existent** : `rolesFromScopes` n'accorde le rôle qu'à un jeton
  portant `admin:read`/`admin:write` ; `refusedAdminScopes` empêche un non-administrateur de les
  OBTENIR (appliqué à l'émission par `TokenService.#grantableScopes`). Porter le rôle ne suffit pas
  à avoir le scope, porter le scope ne suffit pas à avoir le rôle. Session cookie = pas de
  délégation = rôles seuls (Studio inchangé).
- `mcpCallerRoles` (`@nodefony/ai`, `nodefony/mcp/caller.ts`) : la règle unique de toute porte MCP — non protégée →
  opérateur (son périmètre EST sa protection) · protégée + jeton → ses scopes · protégée + anonyme
  toléré → rien. Toute porte future (module d'agents) l'appelle au lieu de la réécrire.
- `forbidden` est une raison DISTINCTE de `not-found` : confondre « pas le droit » et « n'existe
  pas » envoie chercher une autre cible au lieu d'un meilleur jeton.
- ⚠️ Asymétrie NOMMÉE, non fermée : un jeton présenté sur la porte HTTP (`ExternalJwtAuthenticator`,
  `subjectPolicy:"require"`) hérite des rôles du compte local SANS intersection avec ses scopes —
  les routes du plan sont montées par le broker, donc sans `@RequireScope`. Le même porteur obtient
  plus par HTTP que par MCP.
- ⚠️ Un seul rôle ouvre les 94 endpoints : c'est du RBAC **fail-closed**, pas du moindre privilège.
  La granularité suppose que `IAdminEndpoint.role` se différencie.

## Deps

- Kernel → Container, Service, Injector, FileClass, Nodefony, CliKernel, Module, @nodefony/http
- adminPlane → types/IAdminApi, Error (zéro transport, zéro conteneur)
- Module → Service, Kernel, Injector, Container, CliKernel
- CliKernel → Cli, Kernel, Command, Syslog/Pdu
- Injector → Service, Container, Event, Kernel, Nodefony, Fetch, reflect-metadata

## Types CLI

**ICommand** (`src/types/ICommand.ts`):

```typescript
export type KernelEventKey =
  | "onInit"
  | "onPreStart"
  | "onStart"
  | "onPreRegister"
  | "onRegister"
  | "onPreBoot"
  | "onBoot"
  | "onReady"
  | "onServersReady"
  | "onPostReady"
  | "onTerminate";
export interface ICommand {
  name: string;
  kernelEvent: KernelEventKey;
  action(...args: unknown[]): Promise<unknown>;
}
```

Redéfini localement — import circulaire `IKernel→Kernel→Command→IKernel` impossible.

**Command.kernelEvent**: était `keyof typeof Events` (= `string`). Remplacé par `KernelEventKey` (union littérale).

**Command.setEvents()**: guard `eventsRegistered` — empêche double-registration si appelé plusieurs fois.

**preRegister() double-parsing**: bloc `if (this.cli && !this.command) { parseCommandAsync() }` supprimé — redondant (Commander a déjà parsé dans `CliKernel.start()`).

## Gotchas

- `new Kernel()` → toujours `Nodefony.setKernel(this)` → pollue singleton → isole les tests avec mock minimal
- `isModule(null)` → TypeError (pas false)
- Module hooks : prototype method obligatoire, pas arrow/property
- `setCommandComplete` sans `this.command` → toujours false
- `interfacesFilter({})` → l'instantané lui-même (aucun critère posé = rien à filtrer)
- `getDependencies()` : devDependencies exclus, doublons possibles si dep dans deux sections
- `Command.setEvents()` : `eventsRegistered` guard ajouté — idempotent
- **Signaler un arbre = par sa POIGNÉE** : `signalChildTree(child, sig)` (`service/dev/devProcess.ts`), jamais `signalProcessGroup(pid)` sur un PID peut-être sorti — Windows redonne le numéro, `taskkill /T /F` abat un étranger (exit 1). Sorti ⇒ rien sous Windows, groupe seul sous POSIX (`signalExitedGroup`). Sonder un PID reste permis. Garde : `tests/bancsPortables.test.ts`.
- `nodeSecurity` (`checks/nodeSecurity.ts`) : Node de CE poste en retard d'une publication de
  sécurité de SA série → section « SÉCURITÉ DE NODE », INFORMATION hors verdict (relever `engines`
  = rupture). Source = `nodejs.org/dist/index.json` (champ `security`), jamais une table écrite ;
  `NF_NODE_DIST_URL` = URL miroir OU chemin de fichier. Injoignable ⇒ état `advisory` : affiché
  NON CONTRÔLÉ, ne condamne JAMAIS sous `--strict` (`preventedChecks` l'écarte comme `onDemand`/
  `notApplicable`). Le setup vitest du cœur pose une liste factice : aucune suite ne touche le réseau.
