/**
 * Ce que les variables de DÉCOR DE BANC font — la seule part qu'aucun automate
 * ne sait rendre.
 *
 * ## Ce que ce fichier n'est pas
 *
 * Ce n'est pas la liste des variables : elle se relève sur le disque, et
 * `scripts/generate/env-snapshot.ts` la produit gratuitement, exhaustivement, à chaque
 * appel. Une liste tenue à la main aurait des trous, et ne le dirait pas.
 *
 * C'est le **complément** que la lecture du code ne donne pas en un coup d'œil :
 * le rôle en une phrase, la grammaire des valeurs, et surtout **« absente ⇒
 * quoi ? »**. Sur ce dépôt, une variable de décor manquante ne lève jamais —
 * elle fait sauter un banc, et un banc sauté compte comme vert. C'est ce champ,
 * et lui seul, qui évite de conclure sur une preuve qui n'a pas eu lieu.
 *
 * ## La règle
 *
 * Une variable lue UNIQUEMENT sous un banc doit figurer ici, sinon le générateur
 * REFUSE ; une entrée que plus rien ne lit doit en sortir, sinon il refuse
 * aussi. Les deux sens comptent : une description orpheline envoie chercher une
 * variable qui n'existe plus.
 *
 * L'infra et les interrupteurs de coût ne sont **pas** ici : ils vivent dans
 * `scripts/test/vitest/gates.ts`, source unique du dépôt, et le générateur les y LIT.
 *
 * @usage import { BENCH_DECOR, type IEnvDeclaration } from "./env-catalog"
 */

/** Ce qu'il faut savoir d'une variable de décor avant de lancer un banc. */
export interface IEnvDeclaration {
  /** Le rôle, en une phrase auto-suffisante. */
  what: string;
  /** Grammaire des valeurs acceptées, quand elle est bornée. */
  values?: string;
  /** Ce qui se passe quand elle est ABSENTE — le champ décisif. */
  absent: string;
  /** Décor auquel elle appartient : ce qui se pose ensemble se lit ensemble. */
  group: string;
}

/**
 * Les décors de banc, groupés par ce qu'on allume ensemble.
 *
 * Ordre alphabétique — l'ordre d'écriture n'a aucun sens ici, et un ordre
 * arbitraire fait perdre du temps à chaque relecture.
 */
export const BENCH_DECOR: Record<string, IEnvDeclaration> = {
  NF__SECURITY__RATELIMIT__ENABLED: {
    what: "Allume la limitation de débit du pare-feu pour les bancs qui l'attaquent.",
    values: '`"true"` — toute autre valeur laisse la limitation éteinte',
    absent:
      "Les cas qui prouvent le throttling sont SAUTÉS ; la suite reste verte sans avoir exercé la limitation.",
    group: "pare-feu — limitation de débit",
  },
  NF_ADOPT_FIXTURE: {
    what: "Fait déclarer à l'application témoin la table que le banc d'adoption doit trouver.",
    values:
      "`sqlite|postgres|mysql`, éventuellement suffixé `+slug`, `+paire`, `+orphelin` ou `+usurpe`",
    absent:
      "Le fichier d'entité s'importe et n'exporte AUCUNE table : l'adoption n'a rien à adopter, et une génération voit disparaître la table — ce qu'un outil de diff prend pour une suppression.",
    group: "banc d'adoption de base (migrations)",
  },
  NF_BCRYPT_COST: {
    what: "Coût bcrypt du banc de débit du hachage de mots de passe.",
    values: "entier — défaut 12",
    absent: "Le banc mesure au coût 12.",
    group: "banc bcrypt",
  },
  NF_BCRYPT_N: {
    what: "Nombre de hachages mesurés par le banc de débit bcrypt.",
    values: "entier — défaut 32",
    absent: "Le banc mesure 32 hachages.",
    group: "banc bcrypt",
  },
  NF_BENCH_ORM: {
    what: "Monte le décor du banc du cycle ORM dans le module `test` (routes, entités, amorçage).",
    values: "`1` — toute autre valeur laisse le décor absent",
    absent:
      "Les routes du banc ORM n'existent pas : un banc lancé sans elle rend des 404 qu'on prend pour une régression de routage.",
    group: "bancs du module test",
  },
  NF_BENCH_WS_BACKPRESSURE: {
    what: "Monte le point d'entrée WebSocket capable d'inonder une connexion, pour mesurer la contre-pression.",
    values: "`1` — toute autre valeur laisse le point d'entrée absent",
    absent:
      "Le point d'entrée n'existe pas — c'est voulu : offert en permanence, il serait une amplification à la demande de qui la réclame.",
    group: "bancs du module test",
  },
  NF_BENCH_WS_BYTES: {
    what: "Taille en octets de chaque trame émise par le banc de contre-pression WebSocket.",
    values: "entier — défaut 16384",
    absent: "Le banc émet des trames de 16 Kio.",
    group: "bancs du module test",
  },
  NF_BENCH_WS_FRAMES: {
    what: "Nombre de trames émises d'un bloc par le banc de contre-pression WebSocket.",
    values: "entier — défaut 400",
    absent: "Le banc émet 400 trames.",
    group: "bancs du module test",
  },
  NF_BROWSER_TEST_ACTION: {
    what: "Sélecteur de l'élément sur lequel le banc navigateur doit cliquer.",
    values: "sélecteur CSS",
    absent: "Le banc ne clique sur rien et se borne à constater l'affichage.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_API: {
    what: "Route de data plane que le banc navigateur interroge depuis la page.",
    values: "chemin absolu — défaut `/nodefony/kernel/api/info`",
    absent: "Le banc interroge la route d'information du kernel.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_BASE: {
    what: "Origine que le pilote local ouvre.",
    values: "URL — défaut `https://127.0.0.1:5152`",
    absent: "Le banc vise le serveur de développement en TLS local.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_BASE_CONTENEUR: {
    what: "Origine que le navigateur EN CONTENEUR doit ouvrir — elle diffère de l'origine locale, `127.0.0.1` n'y désignant pas l'hôte.",
    values: "URL",
    absent:
      "Le banc en conteneur retombe sur l'origine par défaut du conteneur ; viser le mauvais hôte rend un échec qui ressemble à une panne du produit.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_CHANNEL: {
    what: "Canal temps réel auquel la page doit s'abonner avec succès.",
    values: "nom de canal — défaut `nodefony:supervision`",
    absent: "Le banc éprouve le canal de supervision.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_CHANNEL_REFUSE: {
    what: "Canal dont l'abonnement doit être REFUSÉ — la moitié négative de la preuve.",
    values: "nom de canal — défaut `nodefony:syslog`",
    absent: "Le banc éprouve le refus sur le canal du journal système.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_CONTAINER: {
    what: "Nom du conteneur qui porte le navigateur, quand la voie conteneur est choisie.",
    values: "nom docker — défaut `nodefony-browser`",
    absent: "Le banc s'adresse au conteneur nommé `nodefony-browser`.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_EXPECT: {
    what: "Texte qui doit apparaître à l'écran pour que la page soit tenue pour peuplée.",
    values: "texte — défaut « Santé du framework »",
    absent:
      "Le banc attend le titre par défaut ; mesurer avant que l'écran soit peuplé est l'erreur qui fait conclure faux.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_LOGIN: {
    what: "Chemin du formulaire d'authentification.",
    values: "chemin absolu — défaut `/nodefony/login`",
    absent: "Le banc s'authentifie par l'écran d'administration.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_PAGE: {
    what: "Page authentifiée que le banc ouvre et mesure.",
    values: "chemin absolu — défaut `/nodefony/supervision`",
    absent: "Le banc ouvre l'écran de supervision.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_PAGE_PUBLIQUE: {
    what: "Page atteignable SANS session, pour distinguer un refus d'autorisation d'une panne.",
    values: "chemin absolu — défaut : la page d'authentification",
    absent: "Le banc prend la page d'authentification comme page publique.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_PAGE_SOCKET: {
    what: "Page depuis laquelle le socket est ouvert — il hérite de ses cookies et de son origine.",
    values: "chemin absolu — défaut `/nodefony`",
    absent: "Le socket est ouvert depuis la racine de l'administration.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_PASSWORD: {
    what: "Mot de passe du compte qui doit être ACCEPTÉ.",
    values: "chaîne — défaut `secret`",
    absent: "Le banc utilise le mot de passe de développement.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_PASSWORD_REFUSE: {
    what: "Mot de passe du compte dont l'accès doit être REFUSÉ.",
    values: "chaîne — défaut `secret`",
    absent:
      "Le banc utilise le mot de passe de développement pour le cas négatif.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_SOCKET: {
    what: "Point d'entrée du socket temps réel éprouvé depuis la page.",
    values: "chemin absolu — défaut `/nodefony/studio/api/realtime`",
    absent: "Le banc ouvre le socket de la console d'administration.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_USER: {
    what: "Identifiant du compte qui doit être ACCEPTÉ.",
    values: "chaîne — défaut `admin`",
    absent: "Le banc s'authentifie en administrateur.",
    group: "banc navigateur (devkit)",
  },
  NF_BROWSER_TEST_USER_REFUSE: {
    what: "Identifiant du compte dont l'accès à la page protégée doit être REFUSÉ.",
    values: "chaîne — défaut `user`",
    absent: "Le banc éprouve le refus avec un compte sans privilège.",
    group: "banc navigateur (devkit)",
  },
  NF_CLI_READY_TIMEOUT_MS: {
    what: "Délai accordé au démarrage d'un kernel avant que le banc de la ligne de commande abandonne.",
    values: "millisecondes — défaut 80 000",
    absent:
      "Le banc attend 80 s ; sur une machine lente ou froide, c'est ce délai qui décide, pas le produit.",
    group: "banc de la ligne de commande",
  },
  NF_CLI_TIMEOUT_MS: {
    what: "Délai total d'un cas du banc de la ligne de commande.",
    values: "millisecondes — défaut 120 000",
    absent: "Le banc borne chaque cas à 2 min.",
    group: "banc de la ligne de commande",
  },
  NF_COMPAT_DIR: {
    what: "Dossier où `npm run release:compat` a installé la version PUBLIÉE de `nodefony` et `@nodefony/realtime` (avec son `entry.mjs`), lu par le banc de compatibilité entre versions.",
    values:
      "chemin absolu — posé par `scripts/release/compat.mjs`, jamais à la main",
    absent:
      "Le banc `crossVersion.compat.test.ts` s'ARRÊTE en nommant `npm run release:compat` — jamais un vert sans la version de référence. `npm test` ne le lance pas.",
    group: "banc de compatibilité entre versions",
  },
  NF_COMPAT_VERSION: {
    what: "Version publiée installée dans `NF_COMPAT_DIR`, affichée dans les titres du banc de compatibilité.",
    values: "version semver — posée par `scripts/release/compat.mjs`",
    absent: "Les titres affichent `?` ; rien d'autre ne change.",
    group: "banc de compatibilité entre versions",
  },
  NF_DB_OUTAGE_MONGO_CONTAINER: {
    what: "Nom du conteneur MongoDB que le banc a le droit d'ARRÊTER pour éprouver une coupure réelle.",
    values: "nom docker",
    absent:
      "Le banc de coupure MongoDB est SAUTÉ — le produit n'est jamais mis à l'épreuve d'une base qui tombe.",
    group: "coupure réelle de base",
  },
  NF_DB_OUTAGE_MYSQL_CONTAINER: {
    what: "Nom du conteneur MySQL que le banc a le droit d'ARRÊTER pour éprouver une coupure réelle.",
    values: "nom docker",
    absent: "Le banc de coupure MySQL est SAUTÉ.",
    group: "coupure réelle de base",
  },
  NF_DB_OUTAGE_PG_CONTAINER: {
    what: "Nom du conteneur PostgreSQL que le banc a le droit d'ARRÊTER pour éprouver une coupure réelle.",
    values: "nom docker",
    absent: "Le banc de coupure PostgreSQL est SAUTÉ.",
    group: "coupure réelle de base",
  },
  NF_DEV_MODULE_FIXTURE: {
    what: "Fait lier par le module `test` (policy dev) une table au connecteur de l'application — la configuration que la génération et l'adoption doivent refuser.",
    values: "`sqlite|postgres|mysql`",
    absent:
      "Le fichier d'entité s'importe et n'exporte AUCUNE table : le cas du banc d'adoption qui prouve ce refus échoue, faute de décor.",
    group: "banc d'adoption de base (migrations)",
  },
  NF_GRPC_CONFORMANCE_DEBUG: {
    what: "Fait tracer au lanceur de la suite de conformité gRPC chaque lancement demandé par le runner (version HTTP, TLS, protocole, limite de réception annoncée).",
    values: "`1` — toute autre valeur laisse le lanceur muet",
    absent:
      "Le lanceur (`src/modules/test/conformance/server.mjs`) ne trace rien ; la passe est inchangée.",
    group: "suite de conformité gRPC (#695)",
  },
  NF_HARNESS_PROBE: {
    what: "Sonde du test du harnais HTTP en processus (`framework/…/integration/httpHarness.test.ts`) : l'option `env` la pose avant le démarrage, `close()` doit la retirer.",
    values: "`posée` — valeur fixée par le test lui-même",
    absent:
      "État NORMAL hors du test : il la retire avant de démarrer, et vérifie qu'elle a disparu après `close()`. Rien ne saute sans elle.",
    group: "harnais HTTP en processus",
  },
  NF_MCP_TEST_BASE: {
    what: "Origine de la porte MCP éprouvée par le banc.",
    values: "URL — défaut `https://127.0.0.1:5152`",
    absent: "Le banc vise le serveur de développement en TLS local.",
    group: "banc MCP (devkit)",
  },
  NF_MCP_TEST_RESOURCE_BASE: {
    what: "Origine attendue dans le document de ressource protégée (RFC 9728) — elle diffère de l'origine d'appel.",
    values: "URL — défaut `http://localhost:5151`",
    absent: "Le banc attend l'origine en clair du serveur de développement.",
    group: "banc MCP (devkit)",
  },
  NF_PERF_COUNT: {
    what: "Nombre de messages publiés par la mesure de débit du banc cluster temps réel.",
    values: "entier — défaut 5000",
    absent: "La mesure porte sur 5000 messages.",
    group: "banc cluster temps réel",
  },
  NF_PROMISE_COUNTER_PORT: {
    what: "Port où le compteur de Promises préchargé (`promiseCounter.mjs`, `promise-sites.mjs`) sert son total — la garde du budget de Promises le lit.",
    values: "port — défaut 5199",
    absent:
      "Le compteur écoute sur 5199 ; si ce port est pris, il se tait en le disant, et la garde échoue « compteur injoignable » au lieu de mesurer.",
    group: "budget de Promises (#505)",
  },
  NF_RT_CHANNEL: {
    what: "Canal temps réel sur lequel les exemplaires du banc cluster se parlent.",
    values: "nom de canal — défaut `nodefony:rt:e2e`",
    absent:
      "Les exemplaires partagent le canal par défaut : deux bancs lancés en même temps se mélangent, et le verdict dépend du voisin.",
    group: "banc cluster temps réel",
  },
  NF_WRITE_NOTICE: {
    what: "Fait RÉÉCRIRE par `appEnvNotice.test.ts` la notice `.env.example` du gabarit d'application, depuis `env.ts.tpl` — la seule façon de la produire.",
    values: "`1` — toute autre valeur laisse le test en simple vérification",
    absent:
      "Le test compare seulement : un `env.ts.tpl` modifié sans régénération le fait échouer, en donnant la commande.",
    group: "notice des variables d'environnement",
  },
  NF_WS_RUPTURE_CAP: {
    what: "Plafond de connexions simultanées que la sonde de rupture WebSocket s'autorise.",
    values: "entier — défaut 8000",
    absent:
      "La sonde s'arrête à 8000 : elle mesure alors SON plafond, pas celui du produit — le vrai plafond exige de relever cette borne.",
    group: "sonde de rupture WebSocket",
  },
  NF_NOTIFICATION_REAL_SMTP_URL: {
    what: "Compte SMTP PERSONNEL (Free, OVH, Gmail…) sur lequel le banc manuel `notification/tests/realSmtp.test.ts` envoie les gabarits, pour prouver qu'un vrai fournisseur les accepte — Mailpit accepte tout.",
    values:
      "URL `smtps://identifiant:mot-de-passe@hôte:465` ou `smtp://…:587`, `@` de l'identifiant écrit `%40` ; l'identifiant sert aussi d'expéditeur. Secret : dans `.env` (lu sans être appliqué), jamais commité, jamais en CI.",
    absent:
      "Le banc saute (skip, donc vert) : aucune preuve qu'un fournisseur réel accepte les messages. Voulu en CI — le compte est personnel.",
    group: "banc courriel sur compte réel",
  },
  NF_RUN_REAL_SMTP: {
    what: "Interrupteur du banc manuel `notification/tests/realSmtp.test.ts` : sans lui, le compte posé dans `.env` ne déclenche aucun envoi.",
    values:
      "`1` sur la ligne de commande — lu dans l'environnement du processus SEULEMENT, jamais dans `.env`",
    absent:
      "Le banc saute (skip, donc vert) : `npm test` n'écrit jamais dans une vraie boîte aux lettres.",
    group: "banc courriel sur compte réel",
  },
  NF_NOTIFICATION_REAL_TO: {
    what: "Adresse qui reçoit les courriels du banc manuel sur compte SMTP réel — l'endroit où l'on va REGARDER le rendu (webmail, client lourd).",
    values: "adresse courriel",
    absent:
      "Le banc saute (skip, donc vert), même si `NF_NOTIFICATION_REAL_SMTP_URL` et `NF_RUN_REAL_SMTP` sont posées.",
    group: "banc courriel sur compte réel",
  },
  NF_RUN_REAL_SMS: {
    what: "Interrupteur du banc manuel `src/modules/sms-free-mobile/tests/realSms.test.ts` : sans lui, les identifiants Free Mobile posés dans `.env` ne déclenchent aucun envoi.",
    values:
      "`1` sur la ligne de commande — lu dans l'environnement du processus SEULEMENT, jamais dans `.env`",
    absent:
      "Le banc saute (skip, donc vert) : `npm test` ne fait jamais sonner le téléphone de l'abonné. La non-régression passe par le faux serveur Free du même module.",
    group: "banc SMS sur compte réel",
  },
  NF_BINAURAL_BENCH: {
    what: "Allume le banc du rendu binaural (`media/tests/clientMediaBinauralBench.test.ts`), qui lit les mesures de tête SADIE II.",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent:
      "Le banc est SAUTÉ, donc vert : le retard entre les deux oreilles n'a pas été remesuré.",
    group: "média — banc binaural",
  },
  NF_BINAURAL_LISTEN: {
    what: "Fait écrire au banc binaural des fichiers à écouter au casque (macOS, voix de synthèse du système).",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent: "Aucun fichier d'écoute n'est écrit ; les mesures ne changent pas.",
    group: "média — banc binaural",
  },
  NF_BINAURAL_WRITE: {
    what: "Fait régénérer par le banc binaural les filtres publiés `src/web/spatial/ku100.ts`.",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent: "Le fichier publié n'est pas réécrit.",
    group: "média — banc binaural",
  },
  NF_BS2127_BENCH: {
    what: "Allume la mesure du coût du rendu ITU-R BS.2127 sous Node.",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent: "Le banc est SAUTÉ, donc vert : aucun coût n'a été mesuré.",
    group: "média — banc du rendu BS.2127",
  },
  NF_BS2127_DUMP: {
    what: "Fichier où le banc écrit les gains d'une grille de cas, pour les comparer plus tard.",
    values: "chemin d'un fichier JSON",
    absent: "Rien n'est écrit.",
    group: "média — banc du rendu BS.2127",
  },
  NF_BS2127_COMPARE: {
    what: "Grille de gains écrite auparavant, à laquelle le banc se compare.",
    values: "chemin d'un fichier JSON écrit par `NF_BS2127_DUMP`",
    absent:
      "Aucune comparaison : un écart de calcul avec la version d'avant ne se voit pas.",
    group: "média — banc du rendu BS.2127",
  },
  NF_CHROME: {
    what: "Chemin du navigateur que lancent les bancs Chrome du module média.",
    values: "chemin d'un exécutable",
    absent:
      "Chrome est cherché aux emplacements usuels ; introuvable, les bancs sont SAUTÉS, donc verts.",
    group: "média — bancs dans Chrome",
  },
  NF_CHROME_AUDIO: {
    what: "Laisse sortir le son de Chrome sur la machine, pour mesurer une latence réelle.",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent: "Chrome est muet ; l'outil `airplayLatency.ts` refuse de démarrer.",
    group: "média — bancs dans Chrome",
  },
  NF_GPU_REPORT: {
    what: "Affiche les écarts mesurés par le banc de désentrelacement sur la carte graphique.",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent:
      "Le banc juge de la même façon, sans afficher le détail des écarts.",
    group: "média — bancs dans Chrome",
  },
  NF_KEEP_BENCH: {
    what: "Garde les enregistrements produits par le banc de capture, pour les relire à la main.",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent: "Les enregistrements sont supprimés à la fin du banc.",
    group: "média — bancs dans Chrome",
  },
  NF_REC_MP4: {
    what: "Enregistrement MP4 réel que le banc des conteneurs relit, sans y écrire.",
    values: "chemin d'un fichier MP4",
    absent:
      "Le banc cherche un enregistrement au chemin fixé dans `clientMediaContainerChrome.test.ts` ; s'il n'existe pas, la prise réelle n'est pas éprouvée.",
    group: "média — bancs dans Chrome",
  },
  NF_STREAM_SAMPLE: {
    what: "Adresse d'une vraie station de radio que le banc des sources doit faire entendre.",
    values: "URL d'un flux audio",
    absent:
      "Le cas est SAUTÉ, donc vert : seules les stations simulées ont été écoutées.",
    group: "média — bancs dans Chrome",
  },
  NF_DOC_REALTIME: {
    what: "Exécute les exemples serveur de la documentation à vitesse réelle, avec les réglages affichés dans la page.",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent:
      "Les exemples s'exécutent en accéléré, avec des réglages raccourcis.",
    group: "média — tests Node à la demande",
  },
  NF_MP4_BENCH: {
    what: "Allume la mesure du MP4 : débit, ouverture d'un long fichier, coût d'un saut (demande ffmpeg).",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent: "Le banc est SAUTÉ, donc vert : aucun débit n'a été mesuré.",
    group: "média — tests Node à la demande",
  },
  NF_MP4_FIXTURES: {
    what: "Refabrique les fichiers MP4 de test avec ffmpeg avant de jouer `clientMediaMp4.test.ts`.",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent: "Les fichiers versionnés sont utilisés tels quels.",
    group: "média — tests Node à la demande",
  },
  NF_FOR: {
    what: "Durée pendant laquelle `chromeDecodeErrors.mjs` guette les erreurs de décodage.",
    values: "secondes — défaut 440",
    absent: "L'outil guette 440 secondes.",
    group: "média — outils lancés à la main",
  },
  NF_PAGE: {
    what: "Page que `chromeDecodeErrors.mjs` ouvre pour guetter les erreurs de décodage.",
    values: "URL",
    absent: "L'outil refuse de démarrer et rappelle son usage.",
    group: "média — outils lancés à la main",
  },
  NF_OUT: {
    what: "Dossier où `chromeDecodeErrors.mjs` range les segments en cause.",
    values: "chemin d'un dossier",
    absent: "L'outil refuse de démarrer et rappelle son usage.",
    group: "média — outils lancés à la main",
  },
  NF_HLS: {
    what: "Autre version de hls.js à essayer avec `entryKeys.mjs`.",
    values: "chemin du module hls.js",
    absent: "La version installée avec le module est utilisée.",
    group: "média — outils lancés à la main",
  },
  NF_MEDIA: {
    what: "Autre copie des sources de la bibliothèque, pour comparer deux versions avec `entryKeys.mjs` ou `liveEntry.mjs`.",
    values: "chemin d'un dossier de sources",
    absent: "Les sources du module sont utilisées.",
    group: "média — outils lancés à la main",
  },
  NF_IMAGES: {
    what: "Fait décoder par ffmpeg, sans navigateur, chaque segment réparé par `entryKeys.mjs`, et compare les images.",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent: "`entryKeys.mjs` passe par Chrome.",
    group: "média — outils lancés à la main",
  },
  NF_TWICE: {
    what: "Fait relire par ffmpeg, sans navigateur, l'image clé et la suivante, puis toute l'entrée (`entryKeys.mjs`).",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent: "`entryKeys.mjs` passe par Chrome.",
    group: "média — outils lancés à la main",
  },
  NF_LANES: {
    what: "Nombre de lectures que `entryKeys.mjs` mène ensemble.",
    values: "entier — défaut 6",
    absent: "Six lectures ensemble.",
    group: "média — outils lancés à la main",
  },
  NF_LOG: {
    what: "Affiche le journal interne des décodeurs de Chrome dans `entryKeys.mjs`.",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent: "Seul le verdict par image clé est affiché.",
    group: "média — outils lancés à la main",
  },
  NF_NO_HW: {
    what: "Coupe le décodage matériel de Chrome dans les outils de lecture, pour savoir si un refus vient de la puce.",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent: "Chrome choisit : décodage matériel quand il existe.",
    group: "média — outils lancés à la main",
  },
  NF_ONLY: {
    what: "Images clés à éprouver avec `entryKeys.mjs`, à l'exclusion des autres.",
    values: "rangs séparés par des virgules",
    absent: "Toutes les images clés sont éprouvées.",
    group: "média — outils lancés à la main",
  },
  NF_RAW: {
    what: "Joue les segments sans la réparation de la bibliothèque dans `entryKeys.mjs` : le témoin.",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent: "Les segments sont réparés avant d'être joués.",
    group: "média — outils lancés à la main",
  },
  NF_REPEAT: {
    what: "Nombre d'essais par image clé dans `entryKeys.mjs`, pour un refus intermittent.",
    values: "entier — défaut 1",
    absent: "Un seul essai : un refus intermittent peut passer inaperçu.",
    group: "média — outils lancés à la main",
  },
  NF_SEEKS: {
    what: "Fait sauter `liveEntry.mjs` vers les images clés déjà chargées, au lieu d'ouvrir le direct.",
    values: "`1` — toute autre valeur la laisse éteinte",
    absent: "L'outil mesure des ouvertures, pas des sauts.",
    group: "média — outils lancés à la main",
  },
  NF_WS_RUPTURE_STEP: {
    what: "Pas d'augmentation des connexions entre deux paliers de la sonde de rupture.",
    values: "entier — défaut 1000",
    absent: "La sonde progresse par paliers de 1000 connexions.",
    group: "sonde de rupture WebSocket",
  },
};
