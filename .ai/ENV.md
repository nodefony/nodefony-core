<!-- GÉNÉRÉ par scripts/generate/env-snapshot.ts (npm run env:snapshot).
     NE PAS ÉDITER À LA MAIN.
     Les descriptions d'infra et d'interrupteurs viennent de scripts/test/vitest/gates.ts ;
     celles du décor de banc de scripts/generate/env-catalog.ts. Éditer ici ferait
     diverger la copie de sa source, ce que ce fichier existe pour empêcher. -->

# Variables d'environnement du dépôt

> **La question utile est « absente ⇒ quoi ? »** — sur ce dépôt une variable
> manquante ne lève presque jamais : elle fait sauter des tests en silence,
> et un test sauté compte comme vert.

| Famille | Variables |
| --- | ---: |
| Infrastructure | 14 |
| Interrupteur de coût | 9 |
| Décor de banc | 76 |
| Runtime produit | 105 |

## Décor de banc

Lues UNIQUEMENT par du code de test ou de harnais. Leur absence ne casse
rien : elle change ce qui est EXÉCUTÉ.

### banc bcrypt

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_BCRYPT_COST` | Coût bcrypt du banc de débit du hachage de mots de passe. | entier — défaut 12 | Le banc mesure au coût 12. |
| `NF_BCRYPT_N` | Nombre de hachages mesurés par le banc de débit bcrypt. | entier — défaut 32 | Le banc mesure 32 hachages. |

### banc cluster temps réel

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_PERF_COUNT` | Nombre de messages publiés par la mesure de débit du banc cluster temps réel. | entier — défaut 5000 | La mesure porte sur 5000 messages. |
| `NF_RT_CHANNEL` | Canal temps réel sur lequel les exemplaires du banc cluster se parlent. | nom de canal — défaut `nodefony:rt:e2e` | Les exemplaires partagent le canal par défaut : deux bancs lancés en même temps se mélangent, et le verdict dépend du voisin. |

### banc courriel sur compte réel

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_NOTIFICATION_REAL_SMTP_URL` | Compte SMTP PERSONNEL (Free, OVH, Gmail…) sur lequel le banc manuel `notification/tests/realSmtp.test.ts` envoie les gabarits, pour prouver qu'un vrai fournisseur les accepte — Mailpit accepte tout. | URL `smtps://identifiant:mot-de-passe@hôte:465` ou `smtp://…:587`, `@` de l'identifiant écrit `%40` ; l'identifiant sert aussi d'expéditeur. Secret : dans `.env` (lu sans être appliqué), jamais commité, jamais en CI. | Le banc saute (skip, donc vert) : aucune preuve qu'un fournisseur réel accepte les messages. Voulu en CI — le compte est personnel. |
| `NF_NOTIFICATION_REAL_TO` | Adresse qui reçoit les courriels du banc manuel sur compte SMTP réel — l'endroit où l'on va REGARDER le rendu (webmail, client lourd). | adresse courriel | Le banc saute (skip, donc vert), même si `NF_NOTIFICATION_REAL_SMTP_URL` et `NF_RUN_REAL_SMTP` sont posées. |
| `NF_RUN_REAL_SMTP` | Interrupteur du banc manuel `notification/tests/realSmtp.test.ts` : sans lui, le compte posé dans `.env` ne déclenche aucun envoi. | `1` sur la ligne de commande — lu dans l'environnement du processus SEULEMENT, jamais dans `.env` | Le banc saute (skip, donc vert) : `npm test` n'écrit jamais dans une vraie boîte aux lettres. |

### banc d'adoption de base (migrations)

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_ADOPT_FIXTURE` | Fait déclarer à l'application témoin la table que le banc d'adoption doit trouver. | `sqlite|postgres|mysql`, éventuellement suffixé `+slug`, `+paire`, `+orphelin` ou `+usurpe` | Le fichier d'entité s'importe et n'exporte AUCUNE table : l'adoption n'a rien à adopter, et une génération voit disparaître la table — ce qu'un outil de diff prend pour une suppression. |
| `NF_DEV_MODULE_FIXTURE` | Fait lier par le module `test` (policy dev) une table au connecteur de l'application — la configuration que la génération et l'adoption doivent refuser. | `sqlite|postgres|mysql` | Le fichier d'entité s'importe et n'exporte AUCUNE table : le cas du banc d'adoption qui prouve ce refus échoue, faute de décor. |

### banc de compatibilité entre versions

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_COMPAT_DIR` | Dossier où `npm run release:compat` a installé la version PUBLIÉE de `nodefony` et `@nodefony/realtime` (avec son `entry.mjs`), lu par le banc de compatibilité entre versions. | chemin absolu — posé par `scripts/release/compat.mjs`, jamais à la main | Le banc `crossVersion.compat.test.ts` s'ARRÊTE en nommant `npm run release:compat` — jamais un vert sans la version de référence. `npm test` ne le lance pas. |
| `NF_COMPAT_VERSION` | Version publiée installée dans `NF_COMPAT_DIR`, affichée dans les titres du banc de compatibilité. | version semver — posée par `scripts/release/compat.mjs` | Les titres affichent `?` ; rien d'autre ne change. |

### banc de la ligne de commande

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_CLI_READY_TIMEOUT_MS` | Délai accordé au démarrage d'un kernel avant que le banc de la ligne de commande abandonne. | millisecondes — défaut 80 000 | Le banc attend 80 s ; sur une machine lente ou froide, c'est ce délai qui décide, pas le produit. |
| `NF_CLI_TIMEOUT_MS` | Délai total d'un cas du banc de la ligne de commande. | millisecondes — défaut 120 000 | Le banc borne chaque cas à 2 min. |

### banc MCP (devkit)

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_MCP_TEST_BASE` | Origine de la porte MCP éprouvée par le banc. | URL — défaut `https://127.0.0.1:5152` | Le banc vise le serveur de développement en TLS local. |
| `NF_MCP_TEST_RESOURCE_BASE` | Origine attendue dans le document de ressource protégée (RFC 9728) — elle diffère de l'origine d'appel. | URL — défaut `http://localhost:5151` | Le banc attend l'origine en clair du serveur de développement. |

### banc navigateur (devkit)

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_BROWSER_TEST_ACTION` | Sélecteur de l'élément sur lequel le banc navigateur doit cliquer. | sélecteur CSS | Le banc ne clique sur rien et se borne à constater l'affichage. |
| `NF_BROWSER_TEST_API` | Route de data plane que le banc navigateur interroge depuis la page. | chemin absolu — défaut `/nodefony/kernel/api/info` | Le banc interroge la route d'information du kernel. |
| `NF_BROWSER_TEST_BASE` | Origine que le pilote local ouvre. | URL — défaut `https://127.0.0.1:5152` | Le banc vise le serveur de développement en TLS local. |
| `NF_BROWSER_TEST_BASE_CONTENEUR` | Origine que le navigateur EN CONTENEUR doit ouvrir — elle diffère de l'origine locale, `127.0.0.1` n'y désignant pas l'hôte. | URL | Le banc en conteneur retombe sur l'origine par défaut du conteneur ; viser le mauvais hôte rend un échec qui ressemble à une panne du produit. |
| `NF_BROWSER_TEST_CHANNEL` | Canal temps réel auquel la page doit s'abonner avec succès. | nom de canal — défaut `nodefony:supervision` | Le banc éprouve le canal de supervision. |
| `NF_BROWSER_TEST_CHANNEL_REFUSE` | Canal dont l'abonnement doit être REFUSÉ — la moitié négative de la preuve. | nom de canal — défaut `nodefony:syslog` | Le banc éprouve le refus sur le canal du journal système. |
| `NF_BROWSER_TEST_CONTAINER` | Nom du conteneur qui porte le navigateur, quand la voie conteneur est choisie. | nom docker — défaut `nodefony-browser` | Le banc s'adresse au conteneur nommé `nodefony-browser`. |
| `NF_BROWSER_TEST_EXPECT` | Texte qui doit apparaître à l'écran pour que la page soit tenue pour peuplée. | texte — défaut « Santé du framework » | Le banc attend le titre par défaut ; mesurer avant que l'écran soit peuplé est l'erreur qui fait conclure faux. |
| `NF_BROWSER_TEST_LOGIN` | Chemin du formulaire d'authentification. | chemin absolu — défaut `/nodefony/login` | Le banc s'authentifie par l'écran d'administration. |
| `NF_BROWSER_TEST_PAGE` | Page authentifiée que le banc ouvre et mesure. | chemin absolu — défaut `/nodefony/supervision` | Le banc ouvre l'écran de supervision. |
| `NF_BROWSER_TEST_PAGE_PUBLIQUE` | Page atteignable SANS session, pour distinguer un refus d'autorisation d'une panne. | chemin absolu — défaut : la page d'authentification | Le banc prend la page d'authentification comme page publique. |
| `NF_BROWSER_TEST_PAGE_SOCKET` | Page depuis laquelle le socket est ouvert — il hérite de ses cookies et de son origine. | chemin absolu — défaut `/nodefony` | Le socket est ouvert depuis la racine de l'administration. |
| `NF_BROWSER_TEST_PASSWORD` | Mot de passe du compte qui doit être ACCEPTÉ. | chaîne — défaut `secret` | Le banc utilise le mot de passe de développement. |
| `NF_BROWSER_TEST_PASSWORD_REFUSE` | Mot de passe du compte dont l'accès doit être REFUSÉ. | chaîne — défaut `secret` | Le banc utilise le mot de passe de développement pour le cas négatif. |
| `NF_BROWSER_TEST_SOCKET` | Point d'entrée du socket temps réel éprouvé depuis la page. | chemin absolu — défaut `/nodefony/studio/api/realtime` | Le banc ouvre le socket de la console d'administration. |
| `NF_BROWSER_TEST_USER` | Identifiant du compte qui doit être ACCEPTÉ. | chaîne — défaut `admin` | Le banc s'authentifie en administrateur. |
| `NF_BROWSER_TEST_USER_REFUSE` | Identifiant du compte dont l'accès à la page protégée doit être REFUSÉ. | chaîne — défaut `user` | Le banc éprouve le refus avec un compte sans privilège. |

### banc SMS sur compte réel

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_RUN_REAL_SMS` | Interrupteur du banc manuel `src/modules/sms-free-mobile/tests/realSms.test.ts` : sans lui, les identifiants Free Mobile posés dans `.env` ne déclenchent aucun envoi. | `1` sur la ligne de commande — lu dans l'environnement du processus SEULEMENT, jamais dans `.env` | Le banc saute (skip, donc vert) : `npm test` ne fait jamais sonner le téléphone de l'abonné. La non-régression passe par le faux serveur Free du même module. |

### bancs du module test

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_BENCH_ORM` | Monte le décor du banc du cycle ORM dans le module `test` (routes, entités, amorçage). | `1` — toute autre valeur laisse le décor absent | Les routes du banc ORM n'existent pas : un banc lancé sans elle rend des 404 qu'on prend pour une régression de routage. |
| `NF_BENCH_WS_BACKPRESSURE` | Monte le point d'entrée WebSocket capable d'inonder une connexion, pour mesurer la contre-pression. | `1` — toute autre valeur laisse le point d'entrée absent | Le point d'entrée n'existe pas — c'est voulu : offert en permanence, il serait une amplification à la demande de qui la réclame. |
| `NF_BENCH_WS_BYTES` | Taille en octets de chaque trame émise par le banc de contre-pression WebSocket. | entier — défaut 16384 | Le banc émet des trames de 16 Kio. |
| `NF_BENCH_WS_FRAMES` | Nombre de trames émises d'un bloc par le banc de contre-pression WebSocket. | entier — défaut 400 | Le banc émet 400 trames. |

### budget de Promises (#505)

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_PROMISE_COUNTER_PORT` | Port où le compteur de Promises préchargé (`promiseCounter.mjs`, `promise-sites.mjs`) sert son total — la garde du budget de Promises le lit. | port — défaut 5199 | Le compteur écoute sur 5199 ; si ce port est pris, il se tait en le disant, et la garde échoue « compteur injoignable » au lieu de mesurer. |

### coupure réelle de base

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_DB_OUTAGE_MONGO_CONTAINER` | Nom du conteneur MongoDB que le banc a le droit d'ARRÊTER pour éprouver une coupure réelle. | nom docker | Le banc de coupure MongoDB est SAUTÉ — le produit n'est jamais mis à l'épreuve d'une base qui tombe. |
| `NF_DB_OUTAGE_MYSQL_CONTAINER` | Nom du conteneur MySQL que le banc a le droit d'ARRÊTER pour éprouver une coupure réelle. | nom docker | Le banc de coupure MySQL est SAUTÉ. |
| `NF_DB_OUTAGE_PG_CONTAINER` | Nom du conteneur PostgreSQL que le banc a le droit d'ARRÊTER pour éprouver une coupure réelle. | nom docker | Le banc de coupure PostgreSQL est SAUTÉ. |

### harnais HTTP en processus

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_HARNESS_PROBE` | Sonde du test du harnais HTTP en processus (`framework/…/integration/httpHarness.test.ts`) : l'option `env` la pose avant le démarrage, `close()` doit la retirer. | `posée` — valeur fixée par le test lui-même | État NORMAL hors du test : il la retire avant de démarrer, et vérifie qu'elle a disparu après `close()`. Rien ne saute sans elle. |

### média — banc binaural

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_BINAURAL_BENCH` | Allume le banc du rendu binaural (`media/tests/clientMediaBinauralBench.test.ts`), qui lit les mesures de tête SADIE II. | `1` — toute autre valeur la laisse éteinte | Le banc est SAUTÉ, donc vert : le retard entre les deux oreilles n'a pas été remesuré. |
| `NF_BINAURAL_LISTEN` | Fait écrire au banc binaural des fichiers à écouter au casque (macOS, voix de synthèse du système). | `1` — toute autre valeur la laisse éteinte | Aucun fichier d'écoute n'est écrit ; les mesures ne changent pas. |
| `NF_BINAURAL_WRITE` | Fait régénérer par le banc binaural les filtres publiés `src/web/spatial/ku100.ts`. | `1` — toute autre valeur la laisse éteinte | Le fichier publié n'est pas réécrit. |

### média — banc du rendu BS.2127

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_BS2127_BENCH` | Allume la mesure du coût du rendu ITU-R BS.2127 sous Node. | `1` — toute autre valeur la laisse éteinte | Le banc est SAUTÉ, donc vert : aucun coût n'a été mesuré. |
| `NF_BS2127_COMPARE` | Grille de gains écrite auparavant, à laquelle le banc se compare. | chemin d'un fichier JSON écrit par `NF_BS2127_DUMP` | Aucune comparaison : un écart de calcul avec la version d'avant ne se voit pas. |
| `NF_BS2127_DUMP` | Fichier où le banc écrit les gains d'une grille de cas, pour les comparer plus tard. | chemin d'un fichier JSON | Rien n'est écrit. |

### média — bancs dans Chrome

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_CHROME` | Chemin du navigateur que lancent les bancs Chrome du module média. | chemin d'un exécutable | Chrome est cherché aux emplacements usuels ; introuvable, les bancs sont SAUTÉS, donc verts. |
| `NF_CHROME_AUDIO` | Laisse sortir le son de Chrome sur la machine, pour mesurer une latence réelle. | `1` — toute autre valeur la laisse éteinte | Chrome est muet ; l'outil `airplayLatency.ts` refuse de démarrer. |
| `NF_GPU_REPORT` | Affiche les écarts mesurés par le banc de désentrelacement sur la carte graphique. | `1` — toute autre valeur la laisse éteinte | Le banc juge de la même façon, sans afficher le détail des écarts. |
| `NF_KEEP_BENCH` | Garde les enregistrements produits par le banc de capture, pour les relire à la main. | `1` — toute autre valeur la laisse éteinte | Les enregistrements sont supprimés à la fin du banc. |
| `NF_REC_MP4` | Enregistrement MP4 réel que le banc des conteneurs relit, sans y écrire. | chemin d'un fichier MP4 | Le banc cherche un enregistrement au chemin fixé dans `clientMediaContainerChrome.test.ts` ; s'il n'existe pas, la prise réelle n'est pas éprouvée. |
| `NF_STREAM_SAMPLE` | Adresse d'une vraie station de radio que le banc des sources doit faire entendre. | URL d'un flux audio | Le cas est SAUTÉ, donc vert : seules les stations simulées ont été écoutées. |

### média — outils lancés à la main

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_FOR` | Durée pendant laquelle `chromeDecodeErrors.mjs` guette les erreurs de décodage. | secondes — défaut 440 | L'outil guette 440 secondes. |
| `NF_HLS` | Autre version de hls.js à essayer avec `entryKeys.mjs`. | chemin du module hls.js | La version installée avec le module est utilisée. |
| `NF_IMAGES` | Fait décoder par ffmpeg, sans navigateur, chaque segment réparé par `entryKeys.mjs`, et compare les images. | `1` — toute autre valeur la laisse éteinte | `entryKeys.mjs` passe par Chrome. |
| `NF_LANES` | Nombre de lectures que `entryKeys.mjs` mène ensemble. | entier — défaut 6 | Six lectures ensemble. |
| `NF_LOG` | Affiche le journal interne des décodeurs de Chrome dans `entryKeys.mjs`. | `1` — toute autre valeur la laisse éteinte | Seul le verdict par image clé est affiché. |
| `NF_MEDIA` | Autre copie des sources de la bibliothèque, pour comparer deux versions avec `entryKeys.mjs` ou `liveEntry.mjs`. | chemin d'un dossier de sources | Les sources du module sont utilisées. |
| `NF_NO_HW` | Coupe le décodage matériel de Chrome dans les outils de lecture, pour savoir si un refus vient de la puce. | `1` — toute autre valeur la laisse éteinte | Chrome choisit : décodage matériel quand il existe. |
| `NF_ONLY` | Images clés à éprouver avec `entryKeys.mjs`, à l'exclusion des autres. | rangs séparés par des virgules | Toutes les images clés sont éprouvées. |
| `NF_OUT` | Dossier où `chromeDecodeErrors.mjs` range les segments en cause. | chemin d'un dossier | L'outil refuse de démarrer et rappelle son usage. |
| `NF_PAGE` | Page que `chromeDecodeErrors.mjs` ouvre pour guetter les erreurs de décodage. | URL | L'outil refuse de démarrer et rappelle son usage. |
| `NF_RAW` | Joue les segments sans la réparation de la bibliothèque dans `entryKeys.mjs` : le témoin. | `1` — toute autre valeur la laisse éteinte | Les segments sont réparés avant d'être joués. |
| `NF_REPEAT` | Nombre d'essais par image clé dans `entryKeys.mjs`, pour un refus intermittent. | entier — défaut 1 | Un seul essai : un refus intermittent peut passer inaperçu. |
| `NF_SEEKS` | Fait sauter `liveEntry.mjs` vers les images clés déjà chargées, au lieu d'ouvrir le direct. | `1` — toute autre valeur la laisse éteinte | L'outil mesure des ouvertures, pas des sauts. |
| `NF_TWICE` | Fait relire par ffmpeg, sans navigateur, l'image clé et la suivante, puis toute l'entrée (`entryKeys.mjs`). | `1` — toute autre valeur la laisse éteinte | `entryKeys.mjs` passe par Chrome. |

### média — tests Node à la demande

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_DOC_REALTIME` | Exécute les exemples serveur de la documentation à vitesse réelle, avec les réglages affichés dans la page. | `1` — toute autre valeur la laisse éteinte | Les exemples s'exécutent en accéléré, avec des réglages raccourcis. |
| `NF_MP4_BENCH` | Allume la mesure du MP4 : débit, ouverture d'un long fichier, coût d'un saut (demande ffmpeg). | `1` — toute autre valeur la laisse éteinte | Le banc est SAUTÉ, donc vert : aucun débit n'a été mesuré. |
| `NF_MP4_FIXTURES` | Refabrique les fichiers MP4 de test avec ffmpeg avant de jouer `clientMediaMp4.test.ts`. | `1` — toute autre valeur la laisse éteinte | Les fichiers versionnés sont utilisés tels quels. |

### notice des variables d'environnement

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_WRITE_NOTICE` | Fait RÉÉCRIRE par `appEnvNotice.test.ts` la notice `.env.example` du gabarit d'application, depuis `env.ts.tpl` — la seule façon de la produire. | `1` — toute autre valeur laisse le test en simple vérification | Le test compare seulement : un `env.ts.tpl` modifié sans régénération le fait échouer, en donnant la commande. |

### pare-feu — limitation de débit

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF__SECURITY__RATELIMIT__ENABLED` | Allume la limitation de débit du pare-feu pour les bancs qui l'attaquent. | `"true"` — toute autre valeur laisse la limitation éteinte | Les cas qui prouvent le throttling sont SAUTÉS ; la suite reste verte sans avoir exercé la limitation. |

### sonde de rupture WebSocket

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_WS_RUPTURE_CAP` | Plafond de connexions simultanées que la sonde de rupture WebSocket s'autorise. | entier — défaut 8000 | La sonde s'arrête à 8000 : elle mesure alors SON plafond, pas celui du produit — le vrai plafond exige de relever cette borne. |
| `NF_WS_RUPTURE_STEP` | Pas d'augmentation des connexions entre deux paliers de la sonde de rupture. | entier — défaut 1000 | La sonde progresse par paliers de 1000 connexions. |

### suite de conformité gRPC (#695)

| Variable | Rôle | Valeurs | Absente ⇒ |
| --- | --- | --- | --- |
| `NF_GRPC_CONFORMANCE_DEBUG` | Fait tracer au lanceur de la suite de conformité gRPC chaque lancement demandé par le runner (version HTTP, TLS, protocole, limite de réception annoncée). | `1` — toute autre valeur laisse le lanceur muet | Le lanceur (`src/modules/test/conformance/server.mjs`) ne trace rien ; la passe est inchangée. |

## Infrastructure

Décrites dans [`scripts/test/vitest/gates.ts`](../scripts/test/vitest/gates.ts), qui porte AUSSI la
commande docker et le rapporteur qui fait échouer la CI quand une cible
déclarée n'a pas été exercée.

| Variable | Cible |
| --- | --- |
| `NF_KEYCLOAK_CLIENT_ID` | Keycloak (connexion OpenID Connect réelle) |
| `NF_KEYCLOAK_CLIENT_SECRET` | Keycloak (connexion OpenID Connect réelle) |
| `NF_KEYCLOAK_ISSUER` | Keycloak (connexion OpenID Connect réelle) |
| `NF_LOKI_TEST_URL` | Loki (serveur réel) |
| `NF_MONGO_TEST_URI` | MongoDB (replica set) |
| `NF_MYSQL_URL` | MySQL Community |
| `NF_OPENSEARCH_TEST_URL` | OpenSearch (serveur réel) |
| `NF_PG_URL` | PostgreSQL |
| `NF_PROXY_HAPROXY_TLS_URL` | Reverse-proxy réels (nginx + haproxy) |
| `NF_PROXY_HAPROXY_URL` | Reverse-proxy réels (nginx + haproxy) |
| `NF_PROXY_NGINX_EDGE_CSP_URL` | Reverse-proxy réels (nginx + haproxy) |
| `NF_PROXY_NGINX_URL` | Reverse-proxy réels (nginx + haproxy) |
| `NF_REDIS_TEST_URL` | Redis (serveur réel) |
| `NF_REDIS_URL` | Redis (serveur réel) |

## Interrupteurs de coût

| Variable | Ce qu'il ouvre |
| --- | --- |
| `NF_REAL_SCHEMA_EVOLUTION` | banc d'évolution d'un schéma réel : fichier { from, to, renames, drops } d'une version à la suivante — posé par bench-real-schema.mjs --evolve |
| `NF_REAL_SCHEMA_SPECS` | banc de schéma réel : chemin du specs.json d'un corpus tiers converti (jamais versionné) — posé par bench-real-schema.mjs |
| `NF_RUN_CLI_BOOT` | boots CLI réels (lents : un kernel par cas) |
| `NF_RUN_CLUSTER_E2E` | scénarios cluster multi-process |
| `NF_RUN_CONPTY` | questions au pied d'une console node-pty — ConPTY sous Windows (exige `npm i --no-save node-pty`) |
| `NF_RUN_DB_OUTAGE` | coupures RÉELLES de base (arrête et relance un conteneur ; exige aussi NF_DB_OUTAGE_{PG,MYSQL,MONGO}_CONTAINER) |
| `NF_RUN_LONG_STREAM` | flux d'octets tenus à leurs délais RÉELS — défaut d'idleTimeout (30 s) et idleTimeout: 0 pendant 40 s, ~80 s en tout |
| `NF_RUN_PERF` | micro-bancs de performance (seuils non déterministes) |
| `NF_RUN_WS_RUPTURE` | sondes de rupture WebSocket (épuisent les ports) |

## Runtime produit (105)

Lues par le produit : leur vérité est le TSDoc de leur site de lecture, et
c'est là qu'elle doit rester — la recopier ici en ferait une seconde vérité.
Ce relevé donne le premier site de lecture, pour y aller directement.

| Variable | Premier site |
| --- | --- |
| `NF__DEBUG` | `src/nodefony/src/kernel/kernelLog.ts:276` |
| `NF_ACCUEIL_PAQUET` | `scripts/release/accueil-gate.mjs:107` |
| `NF_ACCUEIL_REGISTRY` | `scripts/release/accueil-gate.mjs:103` |
| `NF_ACCUEIL_ROOT` | `scripts/release/accueil-gate.mjs:100` |
| `NF_ADMIN_PASSWORD` | `src/packages/@nodefony/http/nodefony/tests/websockets/presence-e2e.test.ts:49` |
| `NF_ALLOW_LONG_BRANCH_COMMIT` | `scripts/repo/commit-guard.mjs:175` |
| `NF_BENCH_AUDIT_NOMINAL` | `src/packages/@nodefony/http/nodefony/service/http-kernel.ts:325` |
| `NF_BENCH_ROUTE` | `src/modules/test/index.ts:124` |
| `NF_BIND_ALL` | `scripts/test/test-all.ts:872` |
| `NF_BOOT_TIMEOUT_MS` | `src/nodefony/src/kernel/Kernel.ts:3310` |
| `NF_BOOT_WARN_MS` | `src/nodefony/src/kernel/Kernel.ts:3322` |
| `NF_BROWSER_ACTION` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/socket.mjs:58` |
| `NF_BROWSER_ACTION_PARAMS` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/socket.mjs:44` |
| `NF_BROWSER_ACTIONS` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs:118` |
| `NF_BROWSER_API` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/socket.mjs:60` |
| `NF_BROWSER_AWAY` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs:144` |
| `NF_BROWSER_AXE` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs:176` |
| `NF_BROWSER_BASE` | `src/nodefony/src/tests/openPage.test.ts:38` |
| `NF_BROWSER_CATEGORIES` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/audit.mjs:189` |
| `NF_BROWSER_CHANNEL` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/socket.mjs:57` |
| `NF_BROWSER_COLOR_SCHEME` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/browser.mjs:198` |
| `NF_BROWSER_CUT` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/watch.mjs:38` |
| `NF_BROWSER_ENGINE` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/audit.mjs:124` |
| `NF_BROWSER_EVAL` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs:78` |
| `NF_BROWSER_EXPECT` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs:77` |
| `NF_BROWSER_FAMILIES` | `src/nodefony/src/tests/openPage.test.ts:47` |
| `NF_BROWSER_FORMFACTOR` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/audit.mjs:55` |
| `NF_BROWSER_FRAME` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs:787` |
| `NF_BROWSER_FULLPAGE` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs:1192` |
| `NF_BROWSER_LOGIN` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/browser.mjs:140` |
| `NF_BROWSER_MAXFRAMES` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/watch.mjs:36` |
| `NF_BROWSER_OUT` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/browser.mjs:99` |
| `NF_BROWSER_PAGE` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/audit.mjs:53` |
| `NF_BROWSER_PASSKEYS` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/browser.mjs:393` |
| `NF_BROWSER_PASSWORD` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/browser.mjs:130` |
| `NF_BROWSER_PINGS` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/socket.mjs:62` |
| `NF_BROWSER_PRIMARY` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs:998` |
| `NF_BROWSER_PROBES` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs:156` |
| `NF_BROWSER_REDUCED_MOTION` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/browser.mjs:210` |
| `NF_BROWSER_REST_MS` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs:135` |
| `NF_BROWSER_SEUIL_AUDIT` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/audit.mjs:54` |
| `NF_BROWSER_SEUIL_LENT` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs:862` |
| `NF_BROWSER_SEUIL_LOURD` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs:861` |
| `NF_BROWSER_SOCKET` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/socket.mjs:32` |
| `NF_BROWSER_SOCKET_WAIT` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/socket.mjs:61` |
| `NF_BROWSER_STORAGE` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/browser.mjs:220` |
| `NF_BROWSER_UNTIL` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/watch.mjs:35` |
| `NF_BROWSER_USER` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/browser.mjs:129` |
| `NF_BROWSER_VIEWPORT` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/browser.mjs:107` |
| `NF_BROWSER_WAIT_MS` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/actions.mjs:50` |
| `NF_BROWSER_WHOAMI` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/browser.mjs:157` |
| `NF_BROWSER_WIDTHS` | `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs:1197` |
| `NF_CHROME_REQUIRED` | `src/packages/@nodefony/media/vitest.config.ts:34` |
| `NF_CLUSTER` | `src/nodefony/src/service/cluster/clusterMaster.ts:56` |
| `NF_CLUSTER_PROBE` | `src/nodefony/src/service/cluster/clusterMaster.ts:66` |
| `NF_DATABASE_URL` | `src/nodefony/src/tests/CliIntegration.test.ts:2999` |
| `NF_DEPS_REGISTRY` | `scripts/deps/check-deps-latest.mjs:89` |
| `NF_DEPS_ROOT` | `scripts/deps/check-deps-latest.mjs:87` |
| `NF_DEV_CHILD` | `src/nodefony/src/kernel/supervisorLink.ts:244` |
| `NF_DEV_PORTS` | `src/nodefony/src/tests/devProcess.test.ts:386` |
| `NF_DOCKERHUB_TOKEN` | `scripts/release/hub-description.mjs:277` |
| `NF_DOCKERHUB_USER` | `scripts/release/hub-description.mjs:276` |
| `NF_ENV` | `src/nodefony/src/bin/nodefony.ts:104` |
| `NF_FFMPEG_PATH` | `src/packages/@nodefony/media/tests/repros/hls-nal-split.mjs:16` |
| `NF_GATES_ALLOW` | `scripts/test/vitest/gates.ts:1054` |
| `NF_GATES_EXPECT` | `scripts/test/vitest/gates.ts:1073` |
| `NF_HUB_API` | `scripts/release/hub-description.mjs:60` |
| `NF_HUB_DEPOT` | `scripts/release/hub-description.mjs:66` |
| `NF_HUB_ROOT` | `scripts/release/hub-description.mjs:56` |
| `NF_HUB_SHORT_SOURCE` | `scripts/release/hub-description.mjs:73` |
| `NF_HUB_SOURCE` | `scripts/release/hub-description.mjs:69` |
| `NF_INSTANCE_ID` | `src/packages/@nodefony/framework/nodefony/controller/AdminApiController.ts:105` |
| `NF_JWT_KEYSET` | `src/packages/@nodefony/security/tests/support/keystoreProcess.ts:18` |
| `NF_KERNEL_TRACE_FILE` | `src/nodefony/src/kernel/Kernel.ts:831` |
| `NF_MODE_START` | `src/nodefony/src/kernel/commands/ClusterCommand.ts:71` |
| `NF_MONGODB_DEBUG` | `src/packages/@nodefony/mongoose/tests/unit/config.test.ts:177` |
| `NF_NO_TTY` | `src/nodefony/src/cli/ask.ts:125` |
| `NF_NO_UPDATE_CHECK` | `src/nodefony/src/tests/vitest.setup.ts:16` |
| `NF_NODE_DIST_URL` | `src/nodefony/src/kernel/checks/nodeSecurity.ts:132` |
| `NF_ORM_FLOW` | `src/packages/@nodefony/orm-core/nodefony/src/ormWiring.ts:102` |
| `NF_ORM_HEARTBEAT_MS` | `src/packages/@nodefony/orm-core/nodefony/src/Orm.ts:23` |
| `NF_PERF_PROBE` | `src/packages/@nodefony/http/nodefony/service/http-kernel.ts:206` |
| `NF_POD_NAME` | `src/packages/@nodefony/realtime/nodefony/src/backplane/originId.ts:25` |
| `NF_PORT` | `src/nodefony/src/tests/devProcess.test.ts:450` |
| `NF_PORT_HTTPS` | `src/nodefony/src/tests/devProcess.test.ts:451` |
| `NF_README_ROOT` | `scripts/release/readme-gate.mjs:101` |
| `NF_REALTIME_BACKPLANE_NAMESPACE` | `src/packages/@nodefony/realtime/nodefony/tests/unit/defineRealtimeConfig.test.ts:166` |
| `NF_REALTIME_BACKPLANE_SECRET` | `src/packages/@nodefony/realtime/nodefony/tests/unit/defineRealtimeConfig.test.ts:167` |
| `NF_REALTIME_DRIVER` | `src/packages/@nodefony/realtime/nodefony/tests/unit/defineRealtimeConfig.test.ts:165` |
| `NF_REDIS_HOST` | `src/packages/@nodefony/realtime/nodefony/tests/helpers/redisDecor.ts:8` |
| `NF_REDIS_PASSWORD` | `src/packages/@nodefony/realtime/nodefony/tests/helpers/redisDecor.ts:7` |
| `NF_REDIS_PORT` | `src/nodefony/src/tests/envShortcuts.test.ts:251` |
| `NF_RELEASE_REPO` | `scripts/release/pack-all.mjs:105` |
| `NF_RUNTIME_STATE_DIR` | `src/nodefony/src/tests/devProcess.test.ts:695` |
| `NF_SMS_FREE_MOBILE_KEY` | `src/modules/sms-free-mobile/tests/realSms.test.ts:52` |
| `NF_SMS_FREE_MOBILE_OWNER` | `src/modules/sms-free-mobile/tests/realSms.test.ts:61` |
| `NF_SMS_FREE_MOBILE_USER` | `src/modules/sms-free-mobile/tests/realSms.test.ts:48` |
| `NF_START` | `src/nodefony/src/kernel/Kernel.ts:643` |
| `NF_TEST_ENV` | `src/packages/@nodefony/devkit/tests/integration/mcp-http.test.ts:67` |
| `NF_TLS_CA_FILE` | `src/packages/@nodefony/http/nodefony/tests/unit/httpRegisterTrust.test.ts:62` |
| `NF_TURBO_OUTPUT_LOGS` | `scripts/repo/turbo.mjs:107` |
| `NF_USER_PASSWORD` | `src/packages/@nodefony/http/nodefony/tests/websockets/presence-e2e.test.ts:50` |
| `NF_WORKER_SLOT` | `src/nodefony/src/service/cluster/ClusterManager.ts:84` |
| `NF_WORKERS` | `src/nodefony/src/service/cluster/topology.ts:89` |
| `NF_X` | `src/nodefony/src/tests/reservedEnv.test.ts:176` |

