---
title: "nodefony-multipod-bench — fiche de skill"
navTitle: nodefony-multipod-bench
lang: fr
audience: [developer]
topic: skills
status: stable
updated: 2026-11-30
generated: .claude/skills/nodefony-skill/scripts/skills-doc.mjs
source: ".claude/skills/nodefony-multipod-bench/SKILL.md"
---

# `nodefony-multipod-bench`

> Monte un banc MULTI-PODS réel — plusieurs applications partageant un bus Redis — pour prouver un comportement cluster invisible aux tests unitaires : fan-out cross-pod, cloisonnement entre applications, injection depuis le bus, latence et débit de bout en bout.

📍 [Documentation](../index.md) › [Outillage agents](../outillage-agents.md) › **nodefony-multipod-bench**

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
| Corps | 153 lignes |
| Coût d'activation | ~3 963 tokens (le corps est chargé à l'invocation) |
| Description | 988 / 1024 caractères |
| Déclencheurs | 12 |
| Ressources `references/` | 2 page(s) |
| Scripts | 17 |
| Conformité | ✅ conforme au standard |

## Ce qu'il fait

Monte un banc MULTI-PODS réel — plusieurs applications partageant un bus Redis — pour prouver un comportement cluster invisible aux tests unitaires : fan-out cross-pod, cloisonnement entre applications, injection depuis le bus, latence et débit de bout en bout. Fournit le décor (Redis docker, apps liées au framework, ports dédiés), les scripts de mesure (latence, charge, coût de publication, forge d'enveloppe scellée), la matrice d'attaque du backplane et les pièges du lancement multi-instances. À charger AVANT de monter le décor ou de lancer un script : sans le protocole, un banc saturé mesure un backlog et non une latence, et une infra éteinte en route rend les tests silencieusement verts.

## Prérequis

Ce que le décor doit fournir pour que ses scripts disent quelque chose : **serveur UP** · **redis** · **docker** · **base de données**.

## Skills voisins

Ce skill en nomme d'autres — pour déléguer, ou pour dire ce qu'il ne fait pas :

[`load-test`](nodefony-load-test.md) · [`start-server`](nodefony-start-server.md)

## Quand il se déclenche

Formulations qui doivent conduire à l'**invoquer** (et non à lire ses fichiers) :

`banc multi-pods` · `tester en cluster` · `cross-pod` · `deux apps` · `plusieurs pods` · `injection backplane` · `bus Redis partagé` · `fan-out cross-pod` · `prouver en réel` · `backplane secret` · `est-ce que ça marche à plusieurs instances ?` · `les apps sont-elles cloisonnées ?`

## Ce que contient le corps

- Quand ce banc est le bon outil
- 1. Monter le banc — deux commandes
- 2. Ce que le décor contient (et pourquoi)
- 3. La matrice d'attaque du bus
- 4. Les mesures
- 5. Le démontage
- Ce que ce banc a déjà trouvé
- Liens

## Références (chargées à la demande)

Détail déporté hors du corps — chargé seulement quand la tâche l'exige (divulgation progressive).

| Fichier | Ce qu'il couvre | Lignes |
| --- | --- | --: |
| `references/controller.md` | Le controller du banc | 208 |
| `references/pieges.md` | Pièges du banc multi-pods | 89 |


## Scripts embarqués

Rôle, invocation, options et variables d'environnement — **extraits du source** de chaque
script, donc toujours à jour après régénération.

| Script | Rôle | Options | Variables d'environnement |
| --- | --- | --- | --- |
| `scripts/bench.mjs` | Banc de charge F83 — latence de bout en bout d'un fan-out CROSS-POD. | — | — |
| `scripts/bus-bytes.mjs` | bus-bytes.mjs — ce que coûtent des OCTETS sur le bus Redis entre deux serveurs : JSON + base64 (ce qu'une application devait faire avant le sujet binaire) contre le sujet binaire CBOR (ADR-0021 S6, #618). | `--child` `--flood` `--out` `--pings` `--runs` `--secret` `--sizes` `--window` | `NF_REDIS_TEST_URL` |
| `scripts/db-outage-pod.mjs` | **Banc — une application Nodefony en PRODUCTION face à la chute de sa base.** | `--container` `--db` `--format` `--port` `--workers` | `NF_DATABASE_URL` |
| `scripts/db-persistance-pod.mjs` | Banc E2E SYSTÈME — une donnée écrite par HTTP survit-elle au pod qui l'a écrite ? | `--url` | `NF_DATABASE_URL` |
| `scripts/db-readiness-pod.mjs` | **Banc — ce que la sonde de disponibilité fait d'un schéma qui ne colle pas.** | `--container` `--db` `--format` `--port` | — |
| `scripts/forge.mjs` | — | — | — |
| `scripts/ipc-bytes.mjs` | ipc-bytes.mjs — ce que coûte la sérialisation `advanced` (clonage structuré) de l'IPC du cluster, que le master pose depuis #618, face au JSON d'avant : - OCTETS : JSON + base64 (avant) contre `Uint8Array` brut en `advanced` ; - TEXTE ORDINAIRE : la même enveloppe realtime en JSON et en `advanced` — le changement s'applique à TOUT l'IPC, il ne doit pas ralentir le cas courant. | `--child` `--flood` `--pings` `--runs` `--sizes` `--window` | — |
| `scripts/latency.mjs` | Latence PURE du chemin cross-pod, hors saturation : 1 client, messages espacés (aucun backlog). Mesure : publish A1 → sceau → Redis → ingress A2 → fan-out → frame WS. node latency.mjs <portRx> <portTx> <nbMessages> <intervalleMs> / | — | — |
| `scripts/listen.mjs` | Écouteur du banc F83 — WebSocket brut parlant le JSON-RPC 2.0 de la socket Nodefony. Se connecte au pod demandé, s'abonne à `chat:room1`, et rend en JSON tout ce qui est arrivé pendant la fenêtre d'écoute. | — | — |
| `scripts/mempeak.sh` | Pic mémoire d'un pod pendant une rafale de publications. | — | — |
| `scripts/presence-pods.mjs` | Preuve « le chat sur deux pods » (ADR-0025, #760 étape 5) : présence, frappe et départs vus d'un pod à l'autre, à travers un VRAI Redis, avec le VRAI client navigateur (`NodefonySocket` de `nodefony/client`, chargé depuis le `dist` de l'application comme le ferait une page). | `--app` `--other` | `NF_REDIS_URL` |
| `scripts/presence-soak.mjs` | Soak de la PRÉSENCE répartie (ADR-0025, #760 étape 5) : des onglets RÉELS (`NodefonySocket` du `dist` de l'application) arrivent et repartent sans arrêt sur `nodefony cluster -w N` — les workers se partagent le port, donc chaque onglet tombe sur un worker que personne ne choisit. Toutes les `--every` secondes la charge se FIGE et le banc exige que TOUS les onglets s'accordent sur le compte exact, vue complète. […] | `--driver` `--every` `--max` `--minutes` `--port` `--workers` | `NF_REDIS_URL` |
| `scripts/pubcost.mjs` | — | — | — |
| `scripts/run.sh` | Démarre les pods du banc : deux instances de la première application (même secret = pairs légitimes) et une instance de la seconde SANS secret (le témoin non protégé, indispensable au contrôle négatif). | `--stop` | `NF_BENCH_SECRET` `NF_BENCH_SNAPSHOT_DELAY_MS` |
| `scripts/setup.sh` | Monte le banc multi-pods : Redis + N applications générées, liées au framework local, configurées sur un bus commun. Idempotent : relancer ne casse rien. | `--controller` `--frontend` `--link` `--no-auth-warning` `--no-install` `--no-service` `--preset` `--yes` | `APP` |
| `scripts/snapshot-pods.mjs` | L'ÉTAT d'un canal remis à l'arrivant, entre DEUX PODS réels (#884) — bus Redis, WebSocket brut parlant le JSON-RPC de la socket Nodefony. | — | — |
| `scripts/soak.mjs` | Charge soutenue cross-pod, par paliers de connexions. | — | — |

**Invocation telle que documentée dans chaque script :**

```bash
node bench.mjs <portRécepteur> <portÉmetteur> <connexions> <rafales>
node .claude/skills/nodefony-multipod-bench/scripts/bus-bytes.mjs \
node db-outage-pod.mjs [--workers N] [--container NOM] [--port P] [--db NOM]
node db-persistance-pod.mjs                          # sqlite fichier (local, sans docker)
node db-readiness-pod.mjs [--container NOM] [--port P] [--db NOM]
Usage : node .claude/skills/nodefony-multipod-bench/scripts/ipc-bytes.mjs \
node latency.mjs <portRx> <portTx> <nbMessages> <intervalleMs>
node listen.mjs <port> <secondes>
node presence-pods.mjs [--app appalpha] [--other appbeta]
node presence-soak.mjs [--minutes 60] [--workers 2] [--driver cluster|redis]
bash scripts/run.sh [dossier] [namespace]
bash scripts/setup.sh [dossier] [namespace]
node snapshot-pods.mjs [portA] [portB] [délaiMs]
node soak.mjs <portRx> <portTx> <paliers> <secondesParPalier>
```

**Toutes les variables lues par ce skill** : `APP` · `NF_BENCH_SECRET` · `NF_BENCH_SNAPSHOT_DELAY_MS` · `NF_DATABASE_URL` · `NF_REDIS_TEST_URL` · `NF_REDIS_URL`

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
| description de 1 à 1024 caractères | ℹ️ normatif | ✅ | 988 | spec § description : 1-1024 car., non vide (quoi + quand) |
| aucun champ hors standard | ℹ️ normatif | ✅ |  | spec § frontmatter : seuls `name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools` (version → `metadata.version`) |
| compatibility ≤ 500 caractères (si présent) | ℹ️ normatif | ✅ | absent | spec § compatibility : 1-500 car. si fourni |
| dossier de ressources nommé `references/` | ℹ️ normatif | ✅ |  | spec § resources : le dossier de détail se nomme `references/` (pluriel) |
| aucun renvoi vers un skill inexistant | projet | ✅ |  | Nodefony : un renvoi vers un skill fusionné/retiré envoie dans le vide |
| aucun renvoi vers une ressource inexistante | projet | ✅ |  | Nodefony : un renvoi `references/x.md` vers un fichier absent envoie l'agent dans le vide |
| aucun numéro de ticket dans la prose | projet | ✅ |  | Nodefony : un numéro d'issue est un pointeur MORT dans un skill — la règle s'y écrit intemporelle (anti-journal) |
| corps < 500 lignes | recommandé | ✅ | 153 | best-practices : corps court (index) + détail en `references/` (divulgation progressive) |

_Le validateur officiel `skills-ref validate` couvre les règles normatives ; ce gate y ajoute les contrôles projet et un rappel des recommandations._

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Fiches des skills](index.md) · [Outillage agents](../outillage-agents.md)
- **Le skill lui-même** : `.claude/skills/nodefony-multipod-bench/SKILL.md` — c'est lui qu'on édite, pas cette fiche.
