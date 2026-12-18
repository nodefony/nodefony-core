---
title: "nodefony-load-test — fiche de skill"
navTitle: nodefony-load-test
lang: fr
audience: [developer]
topic: skills
status: stable
updated: 2026-12-18
generated: .claude/skills/nodefony-skill/scripts/skills-doc.mjs
source: ".claude/skills/nodefony-load-test/SKILL.md"
---

# `nodefony-load-test`

> Charge, stress et DIMENSIONNEMENT HTTP/WebSocket de Nodefony : suites Vitest versionnées (non-régression, sondes de rupture) et des scripts autonomes (plafond WS, débit, RPS, percentiles, capacité d'un pod, cluster).

📍 [Documentation](../index.md) › [Outillage agents](../outillage-agents.md) › **nodefony-load-test**

> [!TIP]
> 🟢 **Conforme** au standard [Agent Skills](https://agentskills.io/specification.md) — _Anthropic (standard ouvert)_.
> ℹ️ **6/6** contrôles normatifs (MUST) · 🛡️ **3/3** projet · 💡 **1/1** recommandé (SHOULD).

> [!NOTE]
> Fiche **générée** par `.claude/skills/nodefony-skill/scripts/skills-doc.mjs` à partir du `SKILL.md`. Ne pas l'éditer :
> corriger le skill, puis régénérer.

| | |
| --- | --- |
| Version | — (non versionné) |
| Famille | Exécuter, diagnostiquer, mesurer |
| Corps | 492 lignes |
| Coût d'activation | ~8 008 tokens (le corps est chargé à l'invocation) |
| Description | 1008 / 1024 caractères |
| Déclencheurs | 17 |
| Ressources `references/` | 6 page(s) |
| Scripts | 87 |
| Conformité | ✅ conforme au standard |

## Ce qu'il fait

Charge, stress et DIMENSIONNEMENT HTTP/WebSocket de Nodefony : suites Vitest versionnées (non-régression, sondes de rupture) et des scripts autonomes (plafond WS, débit, RPS, percentiles, capacité d'un pod, cluster). **À charger AVANT d'en lancer un** : le script produit un chiffre, c'est le protocole qui en fait une mesure — décor requis, médiane de N runs, et les pièges qui ont déjà produit des chiffres faux (mesurer sous rafale ne mesure pas la latence, une variance ×3 ne tranche rien).

## Prérequis

Ce que le décor doit fournir pour que ses scripts disent quelque chose : **serveur UP** · **redis** · **dist à jour (npm run build)** · **docker** · **base de données** · **dist à jour (npm run build) ; l'environnement (NODE_ENV** · **NF_*) vient de l'appelant** · **docker démarré ; `npm run build` puis `npm run release:pack` (tarballs du jour) ; les variantes vivent ~hold s en parallèle (≈ 180 Mo chacune)** · **docker démarré ; `npm run build` puis `npm run release:pack` ; 3 conteneurs vivants (≈ 350 Mo chacun) ; ≈ 50 min**.

## Skills voisins

Ce skill en nomme d'autres — pour déléguer, ou pour dire ce qu'il ne fait pas :

[`devops`](nodefony-devops.md) · [`html-report`](nodefony-html-report.md) · [`start-server`](nodefony-start-server.md) · [`tail-error-logs`](nodefony-tail-error-logs.md)

## Quand il se déclenche

Formulations qui doivent conduire à l'**invoquer** (et non à lire ses fichiers) :

`test de charge` · `stress` · `benchmark` · `combien de connexions` · `jusqu'à la rupture` · `RPS` · `latence p99` · `est-ce que ça tient la charge ?` · `combien de pods ?` · `c'est plus rapide ?` · `impact perf de ce changement ?` · `mesurer avant/après` · `coût mémoire d'un module` · `dimensionner` · `pourquoi plus lent que X` · `où part le CPU d'une requête` · `profiler`

## Ce que contient le corps

- Niveau 1 — Suites vitest versionnées (non-régression)
- Niveau 2 — Scripts client standalone (exploration)
- Niveau 3 — A/B perf MONO PROD (coût du pipeline par requête)
- Repères empiriques (loopback, machine 32 GB) — pour situer un résultat
- 🚨 RÈGLE N°0 — le coût d'une requête se juge COMPARÉ, avant tout audit
- 🚨 RÈGLE N°1 — aucun chiffre sans contrôle de validité
- 🚨 RÈGLE N°1 bis — LATENCE et BLOCAGE sont deux grandeurs ; une seule plafonne un process
- 🚨 RÈGLE N°1 ter — la machine doit être CALME, et le thermal ne suffit pas
- 🚨 RÈGLE N°2 — un banc e2e a un DÉCOR ; décor manquant ≠ échec
- Chercher une FUITE : une PENTE, jamais un delta — `scripts/soak.mjs`
- Mesurer la mémoire d'un process — par ABSENCE, et après un PIC
- Publier les résultats (HTML) — et la question à poser AVANT
- Gotchas (vécus — ne pas réapprendre)
- Références
- Liens

## Références (chargées à la demande)

Détail déporté hors du corps — chargé seulement quand la tâche l'exige (divulgation progressive).

| Fichier | Ce qu'il couvre | Lignes |
| --- | --- | --: |
| `references/ab-perf-mono-prod.md` | Niveau 3 — A/B perf mono prod : détails | 148 |
| `references/catalogue.md` | Catalogue des scripts — ce que chacun prouve | 432 |
| `references/memoire-process.md` | Mesurer la mémoire d'un process — par absence, et après un pic | 44 |
| `references/profil-compare.md` | Profil comparé — le coût d'une requête face à un témoin équitable | 88 |
| `references/protocoles-bancs-charge.md` | Protocoles détaillés des bancs de charge les plus utilisés | 245 |
| `references/reperes-empiriques.md` | Repères empiriques — pour situer un résultat | 30 |


## Scripts embarqués

Rôle, invocation, options et variables d'environnement — **extraits du source** de chaque
script, donc toujours à jour après régénération.

| Script | Rôle | Options | Variables d'environnement |
| --- | --- | --- | --- |
| `scripts/aimd-demo.mjs` | aimd-demo — démonstration LISIBLE et déterministe de la cadence adaptative (AIMD). | — | — |
| `scripts/app-download-probe.mjs` | `binaryType` par défaut de `ws` = "nodebuffer" : `raw` est toujours un `Buffer` ici. | — | — |
| `scripts/bench-ab-mono.sh` | Banc perf A/B — mono process PRODUCTION. Mesure le COÛT DU PIPELINE PAR REQUÊTE. | `--latency` `--show-toplevel` | `BENCH_CONN` `BENCH_DUR` `BENCH_EXPECT_STATUS` `BENCH_INDEX_TARGET` `BENCH_THERM_TARGET` `BENCH_THREADS` `BENCH_URL` `BENCH_WARMUP` `NF_BENCH_OUT` |
| `scripts/bench-out.mjs` | Dossier des sorties de banc, côté JavaScript — miroir de `bench-out.sh`. | `--show-toplevel` | `NF_BENCH_OUT` |
| `scripts/bench-out.sh` | shellcheck shell=bash Où les bancs écrivent leurs sorties (médianes `.med`, détails `.json`, séries refusées, relevés de sonde, journaux, pid) — SEULE définition, sourcée par bench-ab-mono.sh, bench-frameworks/bench.sh, bench-pairs.sh et perf-campaign.sh. | `--show-toplevel` | `NF_BENCH_OUT` |
| `scripts/bench-out.test.mjs` | Les deux copies de la règle « où vont les sorties de banc » — bench-out.sh (bancs bash) et bench-out.mjs (rapports, soak) — rendent le même dossier. | — | `NF_BENCH_OUT` |
| `scripts/bench-report.mjs` | Rapport HTML d'un (ou plusieurs) résultats de banc — pour un HUMAIN qui décide. | — | `OUT` |
| `scripts/bench-request.sh` | La requête d'un banc — UNE implémentation, sourcée par `bench-ab-mono.sh` (camp Nodefony) ET `bench-frameworks/bench.sh` (camps témoins). | `--data` | `BENCH_BODY` `BENCH_EXPECT_STATUS` `BENCH_HEADER` `BENCH_METHOD` |
| `scripts/bisect-perf.sh` | Bissection d'une RÉGRESSION de coût par requête — quel commit a fait monter le ratio Nodefony / témoin du profil comparé ? | `--date` `--detach` `--format` `--no-audit` `--no-fund` `--short` `--step` | `BAD` `NF_BISECT_WT` `THRESHOLD` `WITNESS` |
| `scripts/boot-bench.mjs` | boot-bench.mjs — mesure le temps de boot d'un mode Nodefony (du spawn jusqu'à ce que les serveurs écoutent) et compte le nombre de `new Kernel()` via NF_KERNEL_TRACE_FILE. | `--workers` | — |
| `scripts/boot-profile.mjs` | boot-profile.mjs — AUDIT fin du boot Nodefony. Capture la sortie horodatée d'un boot (jusqu'à "Server Listen on http") et révèle où part le temps : - jalons de phase (onPreStart→onPostReady + Server Listen) avec leur t (ms depuis le 1er log) - top des plus gros écarts entre 2 logs consécutifs (= opérations lentes du boot) | `--workers` | — |
| `scripts/byte-stream-overhead.mjs` | Surcoût d'un flux d'octets du framework face au plancher `source.pipe(res)`. | `--mb` `--quick` `--runs` | — |
| `scripts/capacity-html.mjs` | capacity-html.mjs — rendu du rapport de capacité. | — | — |
| `scripts/capacity.mjs` | capacity.mjs — BANC DE CAPACITÉ + rapport de dimensionnement. | `--capacity` `--json` `--out` `--rupture` `--seconds` `--short` `--skip-ws` `--sockets` `--target` | `NF_ADMIN_PASSWORD` `NF_ADMIN_USER` `NF_HOST` `NF_PORT` `NF_PORT_HTTPS` |
| `scripts/cluster-health-endpoint-e2e.mjs` | Preuve BOUT-EN-BOUT de la forme JSON de l'ENDPOINT santé en mode cluster — ce que le panneau Studio « Realtime Hub » (vue pod) consomme réellement. | — | `E2E_ROLE` `SETTLE` |
| `scripts/cluster-ipc.mjs` | Bench du FIL IPC du backplane cluster Nodefony (mode sans PM2) — mesure le coût RÉEL du fan-out cross-process worker→MASTER(gateway)→workers, AVANT Redis. | — | `BATCH` `BENCH_ROLE` `CHANNEL` `DURATION` `MODE` `PAYLOAD` `RATE` `WORKERS` |
| `scripts/cluster-orm-rich-e2e.mjs` | Preuve BOUT-EN-BOUT du RELAIS ORM RICHE @pid (drill cluster, facette "orm") — sans navigateur. | — | `E2E_ROLE` `SETTLE` |
| `scripts/cluster-probe-e2e.mjs` | Preuve BOUT-EN-BOUT de la SONDE AGRÉGÉE pod (cluster sans PM2) — Phase 4c, mode push. | — | `E2E_ROLE` `SETTLE` |
| `scripts/cluster-realtime-e2e.mjs` | Preuve BOUT-EN-BOUT du realtime cross-process Nodefony (cluster sans PM2) — Phase 4b. | — | `E2E_ROLE` `SETTLE` |
| `scripts/config-env-override-e2e.mjs` | Banc e2e TERRAIN — override de config par variable d'environnement (ADR-0006) — sans navigateur. | — | — |
| `scripts/console-boot-bench.mjs` | Banc — boot CONSOLE du noyau, N runs, médiane. | `--json` | — |
| `scripts/cut-analyze.mjs` | Relit une bissection par court-circuit (`NF_WAIT_CUTS` de `wait-compare.sh`) et rend le COÛT DE CHAQUE ÉTAGE en µs de CPU du fil principal par requête. | `--json` `--partial` | — |
| `scripts/cut-probe.mjs` | Bissection par COURT-CIRCUIT du pipeline HTTP — préchargée dans le serveur (`NODE_OPTIONS=--import=…/cut-probe.mjs`), jamais dans le produit. | — | `NF_BENCH_CUT` |
| `scripts/db-backend-cost.mjs` | db-backend-cost — ce qu'un backend de base de données coûte AU SERVEUR, et non ce qu'il coûte en lui-même. | `--ceiling` `--prove` | `CONC` `JSON_OUT` `NF_DATABASE_URL` `NF_PG_URL` `PG_CONTAINER` `REPS` `ROWS` `SEC` `SERIES` |
| `scripts/debug-runtime-e2e.mjs` | Banc e2e TERRAIN — debug runtime par-module à chaud — sans navigateur. | — | — |
| `scripts/decor-probe.mjs` | Garde de DÉCOR d'un banc de débit Nodefony — préchargée (`node --import`) dans le serveur mesuré. À la PREMIÈRE requête, elle refuse (code 3) si un hook du chemin de requête a un écouteur : un seul suffit à faire passer chaque requête par `fireAsync` (une Promise, une microtâche), coût qu'une application sans ce hook ne paie pas — et que le banc imputerait au framework. Vécu deux fois sur #508, les deux fois posé par le module test (`onRequestScope`, puis `beforeResolve`) ; la seconde n'a été vue qu'au chronométrage in situ, parce que rien ne la cherchait. | — | — |
| `scripts/dev-restart-cycle.mjs` | dev-restart-cycle.mjs — simule un développeur sous le DevSupervisor : modifie un fichier backend, chronomètre jusqu'à la remise en écoute, N cycles, médiane. Le fichier est RESTAURÉ à la fin. Prérequis : serveur de dev lancé par start.sh (journal /tmp/nodefony-server.log). Usage : node dev-restart-cycle.mjs <fichier-backend> [cycles=5] NF_DEV_CYCLE_FRONT=default,vue,angular → chronomètre AUSSI le retour du FRONT : l'instant où le relais `/_vite/<famille>/@vite/client` du serveur RELANCÉ rend 200 pour chaque famille. […] | — | `NF_DEV_CYCLE_FRONT` `NF_DEV_CYCLE_HTTPS_PORT` `NF_DEV_CYCLE_PORT` |
| `scripts/footprint-bench.mjs` | Banc — EMPREINTE d'un process Nodefony qui ne sort pas (démon, serveur) ou coût d'IMPORT paquet par paquet : RSS et tas après GC, pic RSS, CPU, durée jusqu'au dernier module chargé, nombre de modules par paquet. N runs, médiane. | `--app` `--bare` `--input-type` `--label` `--ready` `--runs` | — |
| `scripts/footprint-hook.mjs` | Crochet de banc (`footprint-bench.mjs`) — chargé par `--import=<ce fichier>`. Compte chaque module chargé PAR PAQUET (ESM et CJS, crochets synchrones de `node:module`), attend que le chargement se taise, force deux collectes, écrit la mesure dans `NF_FOOTPRINT_OUT`, puis sort. | — | `NF_FOOTPRINT_OUT` `NF_FOOTPRINT_QUIET_S` `NF_FOOTPRINT_SPLIT` |
| `scripts/graceful-shutdown-e2e.mjs` | Banc e2e du GRACEFUL SHUTDOWN (@nodefony/http, trous 1+3 revue 0.7) — sans navigateur. | `--detach` `--wait` | `H2C_URL` `HTTP_SLOW_URL` `PORT` `WS_URL` |
| `scripts/grpc-stream-throughput.mjs` | Débit d'un flux serveur gRPC comparé à la socket binaire (#695, critère 22 ; ADR-0026 D4 « plancher par message de l'adaptateur »). | `--runs` `--sizes` `--out` `--profile` `--profile-seconds` `--serve-raw` | — |
| `scripts/grpc-unary-overhead.mjs` | Surcoût du pipeline Nodefony par appel gRPC UNAIRE, et débit de ses refus (#695, critères 8 et 27 ; ADR-0026 D4 et D5). | `--runs` `--sizes` `--calls` `--seconds` `--workers` `--concurrency` `--out` `--profile` `--camp` `--profile-seconds` `--serve-raw` `--load` | — |
| `scripts/grpc-unary-vs-open-streams.mjs` | Banc #695 critère 34 (ADR-0026 D8) — le coût d'un appel gRPC UNAIRE ne doit pas dépendre du nombre de flux longs ouverts sur le serveur. | `--detach` `--no-watch` `--wait` | `CALLS` `H2C_URL` `OUT` `PASSES` `SCOPES_URL` `STEPS` |
| `scripts/h2c-vs-h1-bare.mjs` | Témoin du banc h2c-vs-h1.sh : Node NU, sans framework — le coût de HTTP/2 lui-même. HTTP/1.1 et h2c sur deux ports, même réponse triviale. | — | — |
| `scripts/h2c-vs-h1.sh` | HTTP/1.1 contre HTTP/2 en clair (h2c) — « h2c est-il plus rapide derrière mon proxy ? », et surtout : le surcoût de h2c est-il celui de HTTP/2, ou le nôtre ? | `--h1` `--http2-prior-knowledge` | `BARE` `DUR` `PAIRS` `PROBE` `ROUTE` |
| `scripts/header-snapshot.mjs` | Relevé des BLOCS D'EN-TÊTES qu'un serveur rend sur des réponses types — page, JSON, 404, 401, fichier statique, sonde de santé, HEAD, CORS — en HTTP/1.1 ET en HTTP/2. Les valeurs qui changent à chaque requête (date, identifiant de requête, nonce, cookie) sont masquées : deux relevés du même code sont identiques, deux relevés de deux codes se comparent ligne à ligne. | `--diff` | `HOST` `NF_PORT_HTTP` `NF_PORT_HTTPS` |
| `scripts/header-writes-probe.mjs` | Sonde de DIAGNOSTIC — compte, par réponse servie, les `setHeader` NATIFS posés AVANT le `writeHead`, et la forme sous laquelle `writeHead` reçoit ses en-têtes (rien, objet, liste plate). Un seul `setHeader` natif avant le `writeHead` fait retomber Node sur son chemin lent pour TOUTE la réponse (`micro/micro-write-head.mjs`, ligne « mixte ») : c'est ce que cette sonde rend visible, couche appelante comprise. Né de #727. | `--summary` | — |
| `scripts/heap-at-exit.mjs` | Crochet de banc (`console-boot-bench.mjs`) — chargé par `NODE_OPTIONS=--import=<ce fichier>` dans un processus `nodefony` en boot CONSOLE. À la sortie du processus, force deux collectes (exige `--expose-gc`) puis consigne le tas RETENU et la durée de vie du processus (UNE horloge : `process.uptime()`), une ligne JSON par processus, dans le fichier `NF_BENCH_HEAP_FILE`. | — | `NF_BENCH_HEAP_FILE` |
| `scripts/http-load.mjs` | Stress HTTP — N requêtes avec concurrence C sur une route Nodefony. Mesure : RPS, latence p50/p90/p95/p99/max, distribution des codes, erreurs. | — | `BODY` `METHOD` `URL` |
| `scripts/hub-load.mjs` | Charge de la SOCKET Nodefony côté HUB (RealtimeHub) — fait bouger le panneau « Realtime Hub » de Studio (/nodefony/hub) + l'endpoint /nodefony/realtime/api/health. | — | `BATCH` `HOLD_MS` `HOST` `HTTP_PATH` `HTTP_RPS` `MODE` `NF_BENCH_ADMIN_PASSWORD` `NF_BENCH_ADMIN_USER` `NODE_TLS_REJECT_UNAUTHORIZED` `PORT` `WS_URL` |
| `scripts/ic-sites.mjs` | Lit un journal V8 `--log-ic` et rend les sites d'accès aux propriétés qui ont basculé en MÉGAMORPHE (état `N`) — là où V8 renonce au chemin rapide et passe par un cache global (`LoadIC_Megamorphic`, `KeyedLoadIC_Megamorphic`…). | `--log-ic` `--logfile` `--no-logfile-per-isolate` | — |
| `scripts/idempotency-cluster-e2e.mjs` | Banc CROSS-WORKER de l'idempotence distribuée Redis (cluster multi-process, P6.8) — sans navigateur. | `--detach` `--wait` `--workers` | — |
| `scripts/idempotency-postgres-e2e.mjs` | Banc CROSS-POD de l'idempotence distribuée Drizzle/PostgreSQL (axe 3, P6.8) — sans navigateur. | `--profile` | `PG_URL` |
| `scripts/idempotency-userland-e2e.mjs` | Banc e2e USERLAND @Idempotent contre un VRAI Redis (single-pod, P6.8) — sans navigateur. | — | — |
| `scripts/kill-guard.sh` | Garde de mise à mort des bancs — À SOURCER, jamais à exécuter. | — | — |
| `scripts/log-sink-contention.mjs` | Microbench ISOLÉ du driver de sink de log (LB.W / axe W2). | — | `JSON_OUT` `LINES` `ONLY` `RUNS` `VARIANT` `WARMUP` `WID` `WORKERS` |
| `scripts/machine-regime.sh` | RÉGIME MACHINE — l'état du processeur au moment d'une mesure. | `--format` | — |
| `scripts/module-absence.mjs` | Banc — ce qu'un module COÛTE en mémoire, mesuré par son ABSENCE : la même application générée, construite en image Linux (glibc) avec et sans le module, N démarrages par variante, ENTRELACÉS, relevé au repos après un âge fixe. | `--build-arg` `--env-file` `--help` `--hold` `--label` `--modules` `--name` `--preset` `--runs` | — |
| `scripts/native-peak.mjs` | Banc — la mémoire NATIVE rendue (ou non) au système après un pic, par allocateur. | `--after` `--build-arg` `--calm-max` `--conn` `--dur` `--entrypoint` `--env-file` `--help` `--label` `--latency` `--name` `--network` `--no-install-recommends` `--parallel` `--path` `--rest` `--rm` `--runs` `--tail` `--target` `--variants` `--version` `--warmup` | — |
| `scripts/native-sample.mjs` | Lit une capture `sample <pid> <s> -file <f>` (macOS) et rend le temps PROPRE du fil principal, par famille et par frame, en µs par requête — et, quand la table `perf.map` du process est posée à côté de la capture, QUI l'a payé : chaque échantillon natif est imputé à son premier ancêtre JavaScript. | `--accept-noise` `--cpu-prof` `--dir` `--perf-basic-prof` `--prof` | — |
| `scripts/native-sample.test.mjs` | Éprouve le lecteur de captures `sample` (native-sample.mjs) sur une capture miniature écrite à la main : temps propre, nommage par perf.map, imputation au premier ancêtre JS, moyenne par camp. Un changement du format de `sample` ou de la table perf doit faire tomber ce test, pas fausser un banc en silence. npx vitest run .claude/skills/nodefony-load-test/scripts/native-sample.test.mjs | — | — |
| `scripts/perf-campaign.sh` | Campagne de mesure PUBLIABLE, sans surveillance — la matière de `docs/performance/data/<version>.json`, rejouée au protocole de la dernière publication : trois paires de débit, le cas applicatif, et une tenue longue. | `--at` `--capacity` `--conn` `--http-path` `--json` `--minutes` `--only` `--out` `--porcelain` `--seconds` `--short` `--soak-min` `--tries` `--window` | `NF_PARITY_CAMPS` `ONLY` `SOAK_MIN` `TRIES` |
| `scripts/perf-compose.mjs` | Compose `docs/performance/data/<version>.json` depuis le dossier d'une campagne (`perf-campaign.sh`) — les CHIFFRES, jamais le récit. | `--absent` `--allow-missing` `--binary` `--campaign` `--capacity` `--data` `--format` `--from` `--json` `--only` `--quiet` `--reuse` `--soak` `--version` `--write` | — |
| `scripts/perf-figures.mjs` | Les FIGURES du dossier de performance, calculées depuis le jeu publié (`docs/performance/data/<version>.json`) — jamais saisies à la main. | — | — |
| `scripts/poc-bench.mjs` | POC bench — mesure la latence p50/p95/p99 du backend Nodefony pendant que Vite tourne / compile. | `--concurrency` `--duration` `--label` `--touch` `--touch-delay` `--url` | — |
| `scripts/poc-hmr-perf.mjs` | POC HMR perf — mesure le délai end-to-end entre : 1. `fs.utimes()` (touch) sur un fichier source surveillé par Vite 2. réception du 1er message HMR ("update" ou "full-reload") côté client WS | `--file` `--gap-ms` `--iterations` `--vite-url` | — |
| `scripts/prod-readiness-report.mjs` | prod-readiness-report.mjs — « Nodefony peut-il partir en production ? » | `--at` `--campaign` `--data` `--http-path` `--json` `--minutes` `--noindex` `--only` `--out` `--seconds` `--site-path` `--site-url` `--soak` `--window` | — |
| `scripts/profile-analyze.mjs` | Relit un profil `--cpu-prof` pris par `profile-cpu.sh` : temps PROPRE agrégé par fonction et par origine (paquet, module node:, natif), FENÊTRÉ sur les 20 dernières secondes actives — le profil couvre aussi le démarrage — et rapporté en µs par requête servie. | `--callers` `--cpu-prof` | — |
| `scripts/profile-compare.mjs` | Compare DEUX profils pris par `profile-cpu.sh` dans le même décor, poste à poste, en µs par requête. C'est la question qu'un profil isolé ne pose jamais : « combien de trop, et OÙ, par rapport à ce qui est possible ? ». | `--json` | — |
| `scripts/profile-compare.sh` | « Comparé à QUOI ? » — profile Nodefony ET le camp témoin équitable dans le MÊME décor, puis rend l'écart poste par poste en µs par requête. | — | `NF_PROFILE_DIR` |
| `scripts/profile-cpu.sh` | Profil CPU d'un serveur SOUS CHARGE — où part le temps d'une requête. Lance le serveur sous `node --cpu-prof`, le chauffe (wrk non compté), le charge 20 s, puis l'arrête GRACIEUSEMENT (SIGINT : V8 n'écrit le profil qu'à la sortie). Relire ensuite avec `profile-analyze.mjs`, qui fenêtre sur la charge. | `--cpu-prof` `--cpu-prof-dir` `--cpu-prof-interval` `--http2-prior-knowledge` `--max-time` | `BENCH_BODY` `BENCH_CONN` `BENCH_DUR` `BENCH_EXPECT_STATUS` `BENCH_LOGIN` `BENCH_METHOD` `BENCH_PATH` `BENCH_PROTO` `BENCH_STREAMS` `NF_PROFILE_APP_ROOT` `NF_PROFILE_DIR` `PORT` `XENV` |
| `scripts/promise-map.mjs` | Carte des Promises d'UNE requête — OÙ chacune naît, pile par pile. | `--body` `--method` | — |
| `scripts/promise-sites.mjs` | Carte des sites de création des Promises d'UNE requête (#505) — préchargé par `node --import` dans le serveur mesuré. GET :5199/start ouvre la fenêtre, GET :5199/stop la ferme et rend les piles (JSON). Compteur jumeau, pour la garde : `src/packages/@nodefony/http/nodefony/tests/helpers/promiseCounter.mjs`. ⚠️ Sous crochet, V8 crée une Promise jetable par `await` : le compte vaut « Promises + suspensions » — ne se compare qu'à un camp mesuré pareil (nest-fair : 20, Fastify nu : 2, Express : 0 ; Nodefony avant L2 : 53-57). | — | `NF_PROMISE_COUNTER_PORT` |
| `scripts/ratelimit-e2e.mjs` | Banc e2e du RATE-LIMIT GÉNÉRAL par IP (@nodefony/http, P0.3) — sans navigateur. | — | `RL_URL` |
| `scripts/route-scan-cost.mjs` | route-scan-cost — ce que la RÉSOLUTION DE ROUTE coûte à une application, et comment ce coût grandit avec le nombre de routes. | `--diagnostic` `--json` `--measure` `--reps` `--routes` `--scale` `--target` | `JSON_OUT` |
| `scripts/run.sh` | Wrapper unique du skill load-test. Route vers les suites vitest VERSIONNÉES (non-régression de charge) ou vers les scripts client standalone (exploration). | `--config` `--rupture` | — |
| `scripts/scaffold-ws-probe.mjs` | Sonde : prouve que le job de scaffold est bien streamé sur la socket Nodefony. | — | `NF_STEPS` `NF_WAIT` |
| `scripts/server-boot-bench.mjs` | Banc — boot SERVEUR de développement, N cycles start/stop, médiane. | `--keep-last` | — |
| `scripts/soak.mjs` | soak.mjs — TENUE DANS LA DURÉE d'un process Nodefony sous trafic continu. | `--attendre-charge` `--conn` `--force-charge` `--format` `--latency` `--minutes` `--pid` `--show-toplevel` `--skip` `--url` `--version` `--workspace` | — |
| `scripts/span-analyze.mjs` | Relit les fenêtres de `span-probe.mjs` (via `span-run.sh`) et rend, par méthode, la MÉDIANE des runs en ns/requête — brute, puis corrigée du coût de l'enveloppe (étalonné par la sonde, multiplié par les appels imbriqués). | — | — |
| `scripts/span-probe.mjs` | Chronométrage IN SITU des appels d'un étage du pipeline — préchargé dans le serveur COMPLET (`NODE_OPTIONS=--import=…/span-probe.mjs`), jamais dans le produit. | — | `NF_SPAN_PROBE_OUT` `NF_SPAN_SET` |
| `scripts/span-run.sh` | Chronométrage in situ d'un étage (`span-probe.mjs`) sur le serveur Nodefony COMPLET — même décor que `wait-compare.sh` (production, garde machine calme, cible prouvée 200, chauffe non comptée, fenêtre SIGUSR2), sans témoin : la sonde attribue, elle ne compare pas. | — | `BENCH_CONN` `BENCH_DUR` `BENCH_EXPECT_STATUS` `BENCH_PATH` `NF_SPAN_DIR` |
| `scripts/supervision-stress.mjs` | STRESS COMBINÉ « supervision » — pousse SIMULTANÉMENT 3 lanes (HTTP + WebSocket connexions/messages + ORM/DB) en RAMPE par paliers, pour voir le dashboard de SUPERVISION (CPU, mémoire/heap, GC, event-loop, handles) ET le dashboard ORM bouger d'un seul coup d'œil, jusqu'à la rupture. | — | `BATCH` `ERR_RUPTURE` `HOST` `HTTP_PATH` `HTTP_PATHS` `HTTP_STEP` `MSG_HZ` `NF_BENCH_PASSWORD` `NF_BENCH_USER` `ORM_PATH` `ORM_STEP` `PORT` `REFUSAL_PATHS` `REFUSAL_STEP` `STAGES` `STAGE_MS` `WS_PATH` `WS_STEP` |
| `scripts/totp-mfa-attack-e2e.mjs` | Banc ADVERSARIAL 2FA TOTP (P6.17) — red team / blue team, VRAI serveur. | — | — |
| `scripts/totp-mfa-e2e.mjs` | Banc e2e 2FA TOTP step-up (P6.17) — VRAI serveur, sans navigateur. | — | — |
| `scripts/users-admin-factors-e2e.mjs` | Banc e2e — RESET ADMIN des facteurs forts d'un utilisateur (P6.15) — VRAI serveur, session BFF, sans navigateur. Prouve bout-en-bout : NOMINAL (admin ROLE_NODEFONY_ADMIN) : - GET  users/{id}/totp       → 200 (état 2FA) - GET  users/{id}/passkeys   → 200 { credentials } - POST users/{id}/totp/disable → 200 (reset réel) - user inconnu               → 404 ATTACK (anti-IDOR inverse) : - ROLE_USER → 403 sur les 4 endpoints (un user ne reset pas autrui) - anonyme   → 401 | — | `NF_ADMIN_PASSWORD` `NF_USER_PASSWORD` |
| `scripts/wait-analyze.mjs` | Relit les fenêtres de `wait-probe.mjs` (via `wait-compare.sh`) et rend, par camp, la MÉDIANE des runs ramenée à la requête — puis l'écart. | `--json` | — |
| `scripts/wait-compare.sh` | « Où Nodefony ATTEND-il quand le témoin sert ? » — même décor que `profile-compare.sh`, mais sans profileur : la sonde `wait-probe.mjs`, préchargée dans les DEUX camps, encadre la fenêtre de charge et rend ce que le profil CPU ne voit pas (occupation de la boucle, CPU fil principal contre process, GC, tours libuv, écritures socket, changements de contexte). | `--dir` `--interpreted-frames-native` `--perf-basic-prof` | `BENCH_CONN` `BENCH_DUR` `BENCH_PATH` `NF_NATIVE_SAMPLE` `NF_NATIVE_TOP` `NF_WAIT_APP_ROOT` `NF_WAIT_CUTS` `NF_WAIT_DIR` |
| `scripts/wait-lib.mjs` | Lecture des fenêtres de `wait-probe.mjs` — partagée par `wait-analyze.mjs` (deux camps) et `cut-analyze.mjs` (étages d'une bissection) : un seul calcul « par requête », deux lecteurs. | — | — |
| `scripts/wait-probe.mjs` | Sonde « où part le temps HORS du JavaScript » — préchargée dans un serveur (`node --import …/wait-probe.mjs`), identique pour tous les camps. | — | `NF_WAIT_PROBE_OUT` |
| `scripts/webhooks-dataplane-e2e.mjs` | Banc e2e — Data plane WEBHOOKS (P6.13 Slice C) — VRAI serveur, session BFF, sans navigateur. […] | — | `NF_ADMIN_PASSWORD` `NF_USER_PASSWORD` |
| `scripts/ws-backpressure-e2e.mjs` | Contre-pression WebSocket SORTANTE (serveur → client) sur une VRAIE socket. | — | `HOST` `NODE_TLS_REJECT_UNAUTHORIZED` `PORT` `WS_URL` |
| `scripts/ws-conn-cap-e2e.mjs` | Banc e2e du BACKSTOP de connexions WS concurrentes par IP (@nodefony/http, F6c revue 0.6) — sans navigateur. Prouve le CÂBLAGE bout-en-bout du plafond OPT-IN : au-delà de `wsMaxConnectionsPerIp` sockets simultanément ouvertes depuis une même IP, l'upgrade est refusé en `429` avant le `101` (contrat : src/packages/@nodefony/http/docs/rate-limit.md). Distinct du rate-limit (débit) : ici ce sont des sockets HELD open EN MÊME TEMPS (pas une rafale séquentielle). | — | `NODE_TLS_REJECT_UNAUTHORIZED` `WS_URL` |
| `scripts/ws-connections.mjs` | Stress WS — AXE 1 : nombre de connexions simultanées (combien de sockets un process tient), distinct du débit messages (axe 2 → ws-messages.mjs). | `--pending` | `BATCH` `CAP` `HEAP_URL` `HOLD_MS` `STEP` `WS_URL` |
| `scripts/ws-handshake-ratelimit-e2e.mjs` | Banc e2e du RATE-LIMIT du HANDSHAKE WebSocket (@nodefony/http, F5 revue 0.6) — sans navigateur. | — | `HTTP_URL` `NODE_TLS_REJECT_UNAUTHORIZED` `WS_URL` |
| `scripts/ws-messages.mjs` | Stress WS — AXE 2 : débit de messages / fan-out broadcast (combien de frames le pipeline encaisse), distinct du nombre de connexions (axe 1 → ws-connections.mjs). | — | `BURST` `BURSTS` `CLIENTS` `HOST` `MODE` `TIMEOUT_MS` `WS_URL` |
| `scripts/ws-tls-batching.mjs` | ws-tls-batching.mjs — pourquoi l'écho WebSocket sort plus RAPIDE en TLS qu'en clair sur `capacity.mjs`, preuve sur un serveur `ws` NU (sans Nodefony). | — | `WS_BATCH_PAYLOAD` |

**Invocation telle que documentée dans chaque script :**

```bash
Usage : bash .claude/skills/nodefony-load-test/scripts/run.sh aimd
bash bench-ab-mono.sh <label> [KEY=VAL ...]
import { benchOut } from "./bench-out.mjs"
. "$(dirname "${BASH_SOURCE[0]}")/bench-out.sh"
JSON_OUT=tmp/sink.json node .claude/skills/nodefony-load-test/scripts/log-sink-contention.mjs
Usage : node scripts/boot-bench.mjs <runs> -- <args nodefony...>
Usage : node scripts/boot-profile.mjs -- production --workers 1
Usage : node byte-stream-overhead.mjs [--runs 21] [--mb 256] [--quick]
node .claude/skills/nodefony-load-test/scripts/capacity.mjs
node .claude/skills/nodefony-load-test/scripts/cluster-health-endpoint-e2e.mjs
node .claude/skills/nodefony-load-test/scripts/cluster-ipc.mjs
node .claude/skills/nodefony-load-test/scripts/cluster-orm-rich-e2e.mjs
node .claude/skills/nodefony-load-test/scripts/cluster-probe-e2e.mjs
node .claude/skills/nodefony-load-test/scripts/cluster-realtime-e2e.mjs
node .claude/skills/nodefony-load-test/scripts/config-env-override-e2e.mjs
node .claude/skills/nodefony-load-test/scripts/console-boot-bench.mjs 7 tmp/bench/<sujet>-console-boot-before.json
Usage : node cut-analyze.mjs <dossier> <témoin> <coupe…> [--partial] [--json <fichier>]
node .claude/skills/nodefony-load-test/scripts/debug-runtime-e2e.mjs
Usage : node dev-restart-cycle.mjs <fichier-backend> [cycles=5]
node .claude/skills/nodefony-load-test/scripts/footprint-bench.mjs --app <dir> --runs 5 --label worker -- worker:probe
node .claude/skills/nodefony-load-test/scripts/graceful-shutdown-e2e.mjs
node .claude/skills/nodefony-load-test/scripts/grpc-stream-throughput.mjs
node .claude/skills/nodefony-load-test/scripts/grpc-unary-overhead.mjs
node .claude/skills/nodefony-load-test/scripts/grpc-unary-vs-open-streams.mjs
Usage : node h2c-vs-h1-bare.mjs [port HTTP/1.1=5161] [port h2c=5163] [plain|headers=plain]
node .claude/skills/nodefony-load-test/scripts/header-snapshot.mjs avant
bash .claude/skills/nodefony-start-server/start.sh
node .claude/skills/load-test/scripts/http-load.mjs
bash .claude/skills/nodefony-load-test/scripts/run.sh hub
node ic-sites.mjs <v8.log> [top=40] [filtre=regex sur le fichier]
node .claude/skills/nodefony-load-test/scripts/idempotency-cluster-e2e.mjs
node .claude/skills/nodefony-load-test/scripts/idempotency-postgres-e2e.mjs
node .claude/skills/nodefony-load-test/scripts/idempotency-userland-e2e.mjs
node .claude/skills/nodefony-load-test/scripts/log-sink-contention.mjs
node .claude/skills/nodefony-load-test/scripts/module-absence.mjs --modules @nodefony/studio,@nodefony/ai
node .claude/skills/nodefony-load-test/scripts/native-peak.mjs
node native-sample.mjs <capture> <rps>                      # un camp
bash perf-campaign.sh [--at HH:MM] [--out DIR] [--soak-min 90] [--tries 3]
node perf-compose.mjs --campaign tmp/perf-campaign-<date> \
node scripts/poc-bench.mjs [--url http://127.0.0.1:5151/poc/api/data]
node scripts/poc-hmr-perf.mjs --file /abs/path/to/App.tsx
node .claude/skills/nodefony-load-test/scripts/prod-readiness-report.mjs
Usage : node profile-analyze.mjs <dossier> [requêtes] [top=40] [--callers <fonction>]
Usage : node profile-compare.mjs <dossier A> <dossier B> [top=25] [--json <fichier>]
node promise-map.mjs [url] [--method POST] [--body '{"a":1}'] [KEY=VAL …]
bash .claude/skills/nodefony-start-server/start.sh
node .claude/skills/nodefony-load-test/scripts/route-scan-cost.mjs
Usage : node scaffold-ws-probe.mjs <cookie> [type] [name]
node .claude/skills/nodefony-load-test/scripts/server-boot-bench.mjs 7 tmp/bench/<sujet>-server-boot-before.json
node .claude/skills/nodefony-load-test/scripts/soak.mjs
Usage : node span-analyze.mjs <dossier>
node .claude/skills/nodefony-load-test/scripts/supervision-stress.mjs
Lancement : node .claude/skills/nodefony-load-test/scripts/totp-mfa-attack-e2e.mjs
node .claude/skills/nodefony-load-test/scripts/totp-mfa-e2e.mjs
node .claude/skills/nodefony-load-test/scripts/users-admin-factors-e2e.mjs
Usage : node wait-analyze.mjs <dossier> <campA> <campB> [--json <fichier>]
node .claude/skills/nodefony-load-test/scripts/webhooks-dataplane-e2e.mjs
bash .claude/skills/nodefony-start-server/start.sh
NF__HTTP__WSMAXCONNECTIONSPERIP=3 bash .claude/skills/nodefony-start-server/start.sh
node .claude/skills/load-test/scripts/ws-connections.mjs
bash .claude/skills/nodefony-start-server/start.sh
node .claude/skills/load-test/scripts/ws-messages.mjs
node .claude/skills/nodefony-load-test/scripts/ws-tls-batching.mjs
```

**Toutes les variables lues par ce skill** : `BAD` · `BARE` · `BATCH` · `BENCH_BODY` · `BENCH_CONN` · `BENCH_DUR` · `BENCH_EXPECT_STATUS` · `BENCH_HEADER` · `BENCH_INDEX_TARGET` · `BENCH_LOGIN` · `BENCH_METHOD` · `BENCH_PATH` · `BENCH_PROTO` · `BENCH_ROLE` · `BENCH_STREAMS` · `BENCH_THERM_TARGET` · `BENCH_THREADS` · `BENCH_URL` · `BENCH_WARMUP` · `BODY` · `BURST` · `BURSTS` · `CALLS` · `CAP` · `CHANNEL` · `CLIENTS` · `CONC` · `DUR` · `DURATION` · `E2E_ROLE` · `ERR_RUPTURE` · `H2C_URL` · `HEAP_URL` · `HOLD_MS` · `HOST` · `HTTP_PATH` · `HTTP_PATHS` · `HTTP_RPS` · `HTTP_SLOW_URL` · `HTTP_STEP` · `HTTP_URL` · `JSON_OUT` · `LINES` · `METHOD` · `MODE` · `MSG_HZ` · `NF_ADMIN_PASSWORD` · `NF_ADMIN_USER` · `NF_BENCH_ADMIN_PASSWORD` · `NF_BENCH_ADMIN_USER` · `NF_BENCH_CUT` · `NF_BENCH_HEAP_FILE` · `NF_BENCH_OUT` · `NF_BENCH_PASSWORD` · `NF_BENCH_USER` · `NF_BISECT_WT` · `NF_DATABASE_URL` · `NF_DEV_CYCLE_FRONT` · `NF_DEV_CYCLE_HTTPS_PORT` · `NF_DEV_CYCLE_PORT` · `NF_FOOTPRINT_OUT` · `NF_FOOTPRINT_QUIET_S` · `NF_FOOTPRINT_SPLIT` · `NF_HOST` · `NF_NATIVE_SAMPLE` · `NF_NATIVE_TOP` · `NF_PARITY_CAMPS` · `NF_PG_URL` · `NF_PORT` · `NF_PORT_HTTP` · `NF_PORT_HTTPS` · `NF_PROFILE_APP_ROOT` · `NF_PROFILE_DIR` · `NF_PROMISE_COUNTER_PORT` · `NF_SPAN_DIR` · `NF_SPAN_PROBE_OUT` · `NF_SPAN_SET` · `NF_STEPS` · `NF_USER_PASSWORD` · `NF_WAIT` · `NF_WAIT_APP_ROOT` · `NF_WAIT_CUTS` · `NF_WAIT_DIR` · `NF_WAIT_PROBE_OUT` · `NODE_TLS_REJECT_UNAUTHORIZED` · `ONLY` · `ORM_PATH` · `ORM_STEP` · `OUT` · `PAIRS` · `PASSES` · `PAYLOAD` · `PG_CONTAINER` · `PG_URL` · `PORT` · `PROBE` · `RATE` · `REFUSAL_PATHS` · `REFUSAL_STEP` · `REPS` · `RL_URL` · `ROUTE` · `ROWS` · `RUNS` · `SCOPES_URL` · `SEC` · `SERIES` · `SETTLE` · `SOAK_MIN` · `STAGES` · `STAGE_MS` · `STEP` · `STEPS` · `THRESHOLD` · `TIMEOUT_MS` · `TRIES` · `URL` · `VARIANT` · `WARMUP` · `WID` · `WITNESS` · `WORKERS` · `WS_BATCH_PAYLOAD` · `WS_PATH` · `WS_STEP` · `WS_URL` · `XENV`

### Détail des scripts auto-documentés

#### `scripts/bench-out.mjs`


```bash
import { benchOut } from "./bench-out.mjs"
```

| Variable | Rôle |
| --- | --- |
| `NF_BENCH_OUT` | dossier des sorties (défaut : <racine du dépôt>/tmp/bench/ab) |

#### `scripts/bench-out.sh`


```bash
. "$(dirname "${BASH_SOURCE[0]}")/bench-out.sh"
```

| Variable | Rôle |
| --- | --- |
| `NF_BENCH_OUT` | dossier des sorties (défaut : <racine du dépôt>/tmp/bench/ab) |

#### `scripts/console-boot-bench.mjs`

Produit : médianes wall/uptime/heapUsed/rss en JSON (défaut : tmp/bench/console-boot.json)

```bash
node .claude/skills/nodefony-load-test/scripts/console-boot-bench.mjs 7 tmp/bench/<sujet>-console-boot-before.json
node .claude/skills/nodefony-load-test/scripts/console-boot-bench.mjs 7 tmp/bench/<sujet>-console-boot.json -- inspect routes --json
```

#### `scripts/footprint-bench.mjs`

Produit : médianes en JSON, `tmp/bench/footprint-<label>.json` ; journaux `tmp/bench/footprint-<label>-<i>.log`

```bash
node .claude/skills/nodefony-load-test/scripts/footprint-bench.mjs --app <dir> --runs 5 --label worker -- worker:probe
node .claude/skills/nodefony-load-test/scripts/footprint-bench.mjs --app <dir> --runs 3 --imports nodefony,@nodefony/http,@nodefony/drizzle
node .claude/skills/nodefony-load-test/scripts/footprint-bench.mjs --app <dir> --runs 5 --label node-nu --bare
```

#### `scripts/grpc-stream-throughput.mjs`

Produit : tableau msg/s et µs/msg par camp, plancher de l'adaptateur et verdict de séparation ; code 1 si une passe est invalide

```bash
node .claude/skills/nodefony-load-test/scripts/grpc-stream-throughput.mjs
node .claude/skills/nodefony-load-test/scripts/grpc-stream-throughput.mjs --runs 9 --sizes 16,65536
```

| Option | Rôle |
| --- | --- |
| `--runs` | passes comptées par camp et par charge (défaut 7, plus une de chauffe) |
| `--sizes` | charges utiles en octets, séparées par des virgules (défaut 16,1024,16384,65536) |
| `--out` | données JSON (défaut tmp/bench/grpc-stream-throughput.json) |
| `--profile` | dossier : profil CPU du serveur sous le seul camp grpc (première charge de --sizes), à lire par profile-analyze.mjs |
| `--profile-seconds` | durée de charge du profil (défaut 25, ≥ 20) |
| `--serve-raw` | interne : démarre le serveur `node:http2` des camps h2-nu et h2-écriture |

#### `scripts/grpc-unary-overhead.mjs`

Produit : tableau série/charge par camp, surcoût du pipeline (8), rapport des refus (27) et verdict de séparation ; code 1 si une passe est invalide

```bash
node .claude/skills/nodefony-load-test/scripts/grpc-unary-overhead.mjs
node .claude/skills/nodefony-load-test/scripts/grpc-unary-overhead.mjs --runs 9 --sizes 16
```

| Option | Rôle |
| --- | --- |
| `--runs` | passes comptées par camp et par charge utile (défaut 7, plus une de chauffe) |
| `--sizes` | longueurs de la phrase envoyée, en octets, séparées par des virgules (défaut 16,1024) |
| `--calls` | appels chronométrés par passe série (défaut 2000) |
| `--seconds` | durée d'une passe sous charge (défaut 3) |
| `--workers` | processus clients sous charge (défaut 2) |
| `--concurrency` | appels en vol par processus client (défaut 32) |
| `--out` | données JSON (défaut tmp/bench/grpc-unary-overhead.json) |
| `--profile` | dossier : profil CPU de l'exemplaire production sous le seul camp `--camp`, à lire par profile-analyze.mjs |
| `--camp` | camp profilé (défaut nodefony ; refus-grpc, refus-json) |
| `--profile-seconds` | durée de charge du profil (défaut 25, ≥ 20) |
| `--serve-raw` | interne : démarre le serveur du camp adaptateur-nu |
| `--load` | interne : processus client d'une passe sous charge |

#### `scripts/module-absence.mjs`

Produit : médianes par variante et écart à `base` sur la sortie ; détail `tmp/bench/module-absence-<label>.json`

```bash
node .claude/skills/nodefony-load-test/scripts/module-absence.mjs --modules @nodefony/studio,@nodefony/ai
node .claude/skills/nodefony-load-test/scripts/module-absence.mjs --modules @nodefony/studio --runs 5 --hold 540 --label studio
```

#### `scripts/native-peak.mjs`

Produit : médianes par variante sur la sortie ; détail `tmp/bench/native-peak-<label>.json` ; code 1 si un run est invalide

```bash
node .claude/skills/nodefony-load-test/scripts/native-peak.mjs
node .claude/skills/nodefony-load-test/scripts/native-peak.mjs --runs 5 --variants glibc,jemalloc --label essai
```

#### `scripts/server-boot-bench.mjs`


```bash
node .claude/skills/nodefony-load-test/scripts/server-boot-bench.mjs 7 tmp/bench/<sujet>-server-boot-before.json
```

| Option | Rôle |
| --- | --- |
| `--keep-last` | laisse le serveur du dernier cycle en vie (pour enchaîner un gate). |

## Conformité au standard Agent Skills

> [!NOTE]
> **Standard [Agent Skills](https://agentskills.io/specification.md)** — Anthropic (standard ouvert).
> **Nature** — ℹ️ _normatif_ : règle **MUST** du standard, un client conforme la refuse ;
> _recommandé_ : **SHOULD** des best-practices ; _projet_ : contrôle propre à Nodefony. La colonne
> _Règle_ cite la source exacte de chaque contrôle.

| Contrôle | Nature | État | Mesure | Règle (source) |
| --- | :---: | :---: | --- | --- |
| name conforme et égal au dossier | ℹ️ normatif | ✅ |  | spec § name : 1-64 car., minuscules alphanumériques + `-`, ni au bord ni consécutifs, = nom du dossier |
| en-tête analysable par un vrai parseur YAML | ℹ️ normatif | ✅ |  | spec § frontmatter : « YAML frontmatter » — un en-tête que YAML refuse n'est pas rendu par GitHub, alors que le parseur de l'agent, tolérant, l'accepte sans un mot |
| description de 1 à 1024 caractères | ℹ️ normatif | ✅ | 1008 | spec § description : 1-1024 car., non vide (quoi + quand) |
| aucun champ hors standard | ℹ️ normatif | ✅ |  | spec § frontmatter : seuls `name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools` (version → `metadata.version`) |
| compatibility ≤ 500 caractères (si présent) | ℹ️ normatif | ✅ | absent | spec § compatibility : 1-500 car. si fourni |
| dossier de ressources nommé `references/` | ℹ️ normatif | ✅ |  | spec § resources : le dossier de détail se nomme `references/` (pluriel) |
| aucun renvoi vers un skill inexistant | projet | ✅ |  | Nodefony : un renvoi vers un skill fusionné/retiré envoie dans le vide |
| aucun renvoi vers une ressource inexistante | projet | ✅ |  | Nodefony : un renvoi `references/x.md` vers un fichier absent envoie l'agent dans le vide |
| aucun numéro de ticket dans la prose | projet | ✅ |  | Nodefony : un numéro d'issue est un pointeur MORT dans un skill — la règle s'y écrit intemporelle (anti-journal) |
| corps < 500 lignes | recommandé | ✅ | 492 | best-practices : corps court (index) + détail en `references/` (divulgation progressive) |

_Le validateur officiel `skills-ref validate` couvre les règles normatives ; ce gate y ajoute les contrôles projet et un rappel des recommandations._

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Fiches des skills](index.md) · [Outillage agents](../outillage-agents.md)
- **Le skill lui-même** : `.claude/skills/nodefony-load-test/SKILL.md` — c'est lui qu'on édite, pas cette fiche.
