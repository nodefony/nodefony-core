---
title: "Booter Nodefony en Docker / Kubernetes (cloud-native)"
navTitle: Docker & cloud-native
lang: fr
module: global
topic: cloud-native-guide
audience: [devops]
tags: [docker, kubernetes, cloud-native, production, signaux, probes, cluster]
version: "doc"
status: stable
updated: 2026-10-06
source: "docs/guides/docker-cloud-native.md"
related: project_pm2_deprecation, project_cloud_native_plan
---

# Booter Nodefony en Docker / Kubernetes

📍 [Documentation](../index.md) › [Guides](README.md) › **Docker & cloud-native**

## Le modèle — un process au premier plan, et l'orchestrateur au-dessus

Un conteneur n'est pas une machine : c'est **un process**, et l'orchestrateur ne connaît que
celui-là. Tout le reste — redémarrage, arrêt, sondes de vie, montée en charge — se décide sur ce
process unique. D'où le principe qui gouverne toute cette page : Nodefony démarre **au premier
plan**, reçoit les signaux directement, et ne se met jamais en arrière-plan.

C'est aussi pourquoi la mise à l'échelle ne se fait pas dans le conteneur mais **au-dessus** : un
process par pod, et l'orchestrateur en lance autant qu'il faut.

## Règle d'or : au premier plan, jamais détaché

En Docker et Kubernetes, le process Node démarre **au premier plan**. **Jamais** en
arrière-plan (`&`), jamais de mise en démon (PM2 a été retiré du framework).

**Pourquoi** : l'orchestrateur (Docker, k8s, systemd) pilote le cycle de vie du container
**via ce process foreground** :

- s'il sort → le container est considéré comme terminé (restart policy / pod restart) ;
- détacher ferait croire au container qu'il a fini → il s'arrête aussitôt ;
- les signaux (`SIGTERM` au `docker stop` / arrêt de pod) doivent atteindre **directement**
  le process Node pour un arrêt propre.

`nodefony production` est **déjà** foreground : le Kernel boote, les serveurs HTTP/WS
écoutent (ce sont leurs handles qui gardent le process vivant), aucune daemonisation.

### Ce que ça donne, mesuré

`nodefony production --workers 1` démarre au premier plan, serveurs à l'écoute. Un `SIGTERM` —
c'est ce qu'envoient `docker stop` et l'arrêt d'un pod — déclenche l'arrêt gracieux : serveurs
HTTP et HTTPS fermés proprement, sortie en code 0, en quelques centaines de millisecondes. Aucun
`SIGKILL` n'est nécessaire.

Les quatre signaux d'arrêt sont attachés au même endroit (`Cli.ts#Cli.handleSignals`), et un **second** signal
pendant l'arrêt coupe court plutôt que d'attendre (`Cli.ts#Cli.constructor`) — c'est ce qui évite un pod
bloqué en fin de vie.

## Trois régimes de boot, trois objets Docker/k8s

| Mode                                       | Commande                            | Type    | Objet k8s                   | Garde le process vivant via                 |
| ------------------------------------------ | ----------------------------------- | ------- | --------------------------- | ------------------------------------------- |
| **Serveur**                                | `nodefony production`               | SERVER  | `Deployment` + `Service`    | handles des serveurs HTTP/WS                |
| **Batch one-shot**                         | `nodefony <module>:<cmd>` (CONSOLE) | CONSOLE | `Job` / `CronJob`           | — (exécute puis `exit 0`)                   |
| **Daemon** (worker queue, consumer, agent) | commande CONSOLE qui park           | CONSOLE | `Deployment` (sans Service) | un handle explicite (socket/consumer/timer) |

> ⚠️ **Daemon CONSOLE** : un `await new Promise(() => {})` ne suffit PAS à garder Node vivant
> (une Promise pending n'est pas un handle d'event loop — Node sort dès l'event loop vide).
> Un vrai daemon tient un handle actif (consumer Kafka/Redis, socket, timer). Vérifié en test.

## Topologie : 1 process = 1 pod (défaut) vs cluster

- **Petit pod k8s + HPA** (recommandé cloud-native) : `nodefony production` = **1 process Node
  par pod**. Le scaling horizontal est délégué à l'orchestrateur (k8s HPA, Cloud Run, Fargate).
- **Serveur dédié multi-cœurs** : `nodefony cluster --workers N` (ou `NF_WORKERS`, qui tient
  compte des limites cgroup — `ProdCommand.ts#Prod`) = un superviseur et N ouvriers dans **le même
  conteneur**.

## Logs

Vers **stdout/stderr**, collectés par Docker puis par un collecteur centralisé (Grafana Alloy,
Fluent Bit, Vector, l'agent Datadog…). C'est la voie **recommandée** : le collecteur a déjà pris une
ligne écrite quand le process meurt, il ne coûte rien aux requêtes, et changer d'outil ne touche pas
au code. Ne pas écrire dans des fichiers depuis le container (éphémère).

Les drivers `loki` et `opensearch` du Log Backplane savent aussi **envoyer** les journaux
directement depuis l'application : c'est une option, pour une démo ou un serveur sans collecteur.
Ce qu'ils apportent surtout, c'est la **relecture** par la console d'administration — mais
aujourd'hui une destination déclarée fait les deux à la fois (détail :
[`syslog.md`](../../src/nodefony/docs/syslog.md)).

## Le Dockerfile — il est GÉNÉRÉ, on ne le recopie pas

`nodefony create app` écrit le `Dockerfile` et le `.dockerignore` de
l'application, doctrine commentée ligne à ligne : multi-stage, installation sans
script, nettoyage de la matière cryptographique **dans** l'étage de construction,
`USER 1000:1000` numérique, sonde sur `/readyz`, forme exec du `CMD`.

Cette page n'en porte donc **pas de copie** : un exemple recopié ici dériverait
du fichier réel sans que rien ne le dise — et c'est exactement ce qui était
arrivé, l'exemple de ce guide ayant perdu en route l'utilisateur non-root, la
sonde et la forme exec du `CMD`. La source est le gabarit :

- le fichier tel qu'il est livré — `src/nodefony/templates/app/base/Dockerfile.tpl`
  dans le dépôt, `Dockerfile` à la racine de l'application générée
- ce que chaque ligne garantit, et ce qui casse sans elle — les commentaires du
  fichier lui-même, qui voyagent avec l'application
- le contrôle qui refuse une régression —
  `src/nodefony/src/tests/create.test.ts`, section « Docker — la doctrine
  cloud-native naît AVEC l'application »

### La base de l'image

L'image part de **`gcr.io/distroless/nodejs24-debian13`** : aucune vulnérabilité
critique ni haute, contre 1 critique et 7 hautes sur `node:24-alpine` et 13 hautes
sur `node:24-slim` — mesuré sur les images FINALES, application comprise. Distroless
ne porte que Node et ses bibliothèques : ni shell, ni gestionnaire de paquets, ni
npm. Sa construction se fait en `node:24-slim`, même libc (glibc) que l'image
finale. `nodejs24-debian12`, restée en Node 24.14.0, est sous le plancher du
framework et ne démarre pas.

Les candidates et leurs chiffres sont en tête du `Dockerfile` généré. **On en
change sans le retoucher** — un fichier retouché ne peut plus être mis à jour par
le framework : les deux bases sont des arguments de construction.

| Argument        | Défaut                                | Sert à                                    |
| --------------- | ------------------------------------- | ----------------------------------------- |
| `NODE_IMAGE`    | `node:24-slim`                        | construire, et fin `with-packages`        |
| `RUNTIME_IMAGE` | `gcr.io/distroless/nodejs24-debian13` | exécuter, fin par défaut                  |
| `PACKAGES`      | _(vide)_                              | paquets système de la fin `with-packages` |

```bash
# un registre interne : les mêmes images, sous son nom
docker build --build-arg NODE_IMAGE=registre.interne/node:24-slim \
             --build-arg RUNTIME_IMAGE=registre.interne/distroless/nodejs24-debian13 .

# un outil système : la seconde fin, avec un gestionnaire de paquets
docker build --target with-packages --build-arg PACKAGES="ffmpeg imagemagick" .

# Alpine (ou slim) comme image FINALE : construction et exécution sur la même base
docker build --target with-packages --build-arg NODE_IMAGE=node:24-alpine .
```

La fin `with-packages` part de `NODE_IMAGE`, la base de construction : même libc
par construction. Elle tient le même contrat que la fin distroless — utilisateur
1000 numérique, `var/` et `tmp/` à lui, sonde `/readyz`, même `CMD` derrière le
même `ENTRYPOINT`, et `node` au même chemin `/nodejs/bin/node` —, donc un
manifeste ou une commande écrits pour l'une servent l'autre. Compose et la CI
générés choisissent la fin par `NF_IMAGE_TARGET` (`runtime` par défaut,
`with-packages`), les paquets par `NF_IMAGE_PACKAGES` et les bases par
`NF_IMAGE_NODE` / `NF_IMAGE_RUNTIME` : l'environnement ou le `.env` pour compose,
les variables du dépôt pour GitHub Actions et GitLab CI — aux deux endroits, sinon
la CI éprouve une autre image que celle qu'on déploie. Des paquets demandés sans
`with-packages` arrêtent la construction en le nommant, au lieu d'être ignorés. Elle se
paie en surface d'attaque (les failles de la base, plus celles des paquets) : ne
la prendre que pour un outil que l'application appelle. La fin par défaut reste
la DERNIÈRE du fichier, c'est ce qui fait d'elle l'image d'un `docker build .`.

> Trois points qui ne se devinent pas :
>
> - les deux étages doivent partager la même **libc** — un binaire natif installé
>   à la construction ne se charge pas sinon, sur un message qui ne parle pas de
>   libc ;
> - `node` n'est pas sur le `PATH` de distroless : un diagnostic passe par
>   `docker exec <conteneur> /nodejs/bin/node …`, et la sonde de santé aussi —
>   le même chemin sur `with-packages`, qui y pose un lien ;
> - le Node d'entrée de l'image est son `ENTRYPOINT` : une commande se change par
>   ses **arguments** (`args:` en Kubernetes, jamais `command:`, qui le
>   remplacerait — et le script lancé n'aurait plus personne pour lire son
>   shebang).

L'image se déploie aussi sur un serveur ARM (AWS Graviton, Raspberry Pi 4/5 en
64 bits, nœuds Kubernetes ARM). La CI générée l'éprouve en `linux/amd64` ; la
variable du dépôt `NF_IMAGE_PLATFORMS=linux/amd64,linux/arm64` y ajoute
l'arm64 — construction et contrôle des couches, et dans la chaîne de production
démarrage, `/readyz` et arrêt en `0` —, sur un runner ARM **natif** plutôt que
sous émulation : `ubuntu-24.04-arm` sur GitHub, `saas-linux-small-arm64` sur
GitLab.com, un runner auto-hébergé par `NF_IMAGE_ARM64_RUNNER` (GitHub) ou
`NF_IMAGE_ARM64_RUNNER_TAG` (GitLab). C'est là que cassent les modules natifs,
au démarrage et jamais à l'installation. Une valeur inconnue arrête la CI en la
nommant ; `linux/arm/v7` (Pi en 32 bits) n'est pas servie, aucune des bases ne
la publie.

### Les deux règles qui survivent à tout changement de base

- **Forme exec** `CMD ["…", "…"]`, jamais `CMD npx nodefony production` : en
  forme shell, `/bin/sh` devient PID 1, ne transmet pas `SIGTERM`, et il n'y a
  plus aucun arrêt gracieux — l'image marche parfaitement, et chaque déploiement
  tue les requêtes en vol sans la moindre trace.
- **Un process au premier plan**, jamais de superviseur dans l'image : la montée
  en charge vient des répliques de l'orchestrateur. Pour un VPS multi-cœurs sans
  orchestrateur, `CMD ["node_modules/nodefony/bin/nodefony","cluster","-w","4"]` reste le seul cas où
  plusieurs process partagent un conteneur.

## Configurer l'image — les secrets que la production exige

Une image Nodefony tourne en `NODE_ENV=production`, et une application en production
**refuse de démarrer sans ses secrets** : elle s'arrête en code `78` (`EX_CONFIG`) en nommant
la variable qui manque. C'est voulu. Un secret tiré au hasard au démarrage invaliderait tout ce
qu'il a signé au redémarrage suivant, et différerait d'un exemplaire à l'autre — une connexion
acceptée par un pod serait refusée par son voisin. S'arrêter en le disant vaut mieux qu'une
panne intermittente découverte en production.

| Variable            | Ce qu'elle protège                                                     | Sans elle, en production                      |
| ------------------- | ---------------------------------------------------------------------- | --------------------------------------------- |
| `NF_CSRF_SECRET`    | le jeton anti-falsification des formulaires                            | **démarrage refusé** (78)                     |
| `NF_JWT_KEYSET`     | la signature des jetons de connexion (paire Ed25519, en JSON)          | **démarrage refusé** si l'application en émet |
| `NF_TOTP_KEY`       | le secret de double authentification de chaque compte, chiffré en base | démarre, double authentification désactivée   |
| `NF_WEBHOOK_KEY`    | les secrets de signature des webhooks, chiffrés en base                | démarre, webhooks désactivés                  |
| `NF_ADMIN_PASSWORD` | le compte `admin` créé au premier démarrage                            | démarre, aucun compte — console inaccessible  |

**Les générer — une fois, et depuis l'image elle-même** (aucun outil sur le poste) :

```bash
docker run --rm mon-app:1.0 node_modules/nodefony/bin/nodefony security:secrets --env > nodefony.env
echo "NF_ADMIN_PASSWORD=…" >> nodefony.env
docker run -p 5151:5151 --env-file nodefony.env mon-app:1.0
```

`--env` écrit une ligne `CLÉ=valeur` par secret, sans guillemets : le format que
`--env-file` lit littéralement. Trois règles, et chacune évite une panne :

- **Les mêmes valeurs pour tous les exemplaires.** Générées une fois, rangées dans le
  gestionnaire de secrets (Secret Kubernetes, coffre-fort), injectées en variables
  d'environnement — jamais régénérées au déploiement.
- **Jamais dans l'image.** Le `.dockerignore` généré écarte `.env` : un secret entré dans une
  couche y reste lisible, même effacé par la couche suivante.
- **Stables dans le temps.** Changer `NF_JWT_KEYSET` refuse les jetons en vol ; une rotation
  ajoute la nouvelle clé au jeu, la rend active, et garde l'ancienne le temps qu'elle expire.

En Kubernetes, ces valeurs vont dans un `Secret` :
[`kubernetes.md`](./kubernetes.md#secret-et-configmap--ce-qui-va-où).

**La liste COMPLÈTE n'est pas recopiée ici** — elle dépend des modules de l'application, et une
copie se périmerait. Elle est générée par l'application elle-même : `.env.example` (par section,
chaque variable avec son exigence et sa place en production), et `npx nodefony env`, qui dit ce
qui est posé, d'où vient chaque valeur, et sort en `78` s'il manque une variable requise.

## Kubernetes — probes & timeouts

Le framework expose **deux sondes, actives par défaut** — rien à écrire :

| Sonde         | Chemin    | Ce qu'elle répond                                                                                                                                            |
| ------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Vivacité      | `/livez`  | 200 tant que le process sert — **y compris pendant l'arrêt** : un pod qui vide ses connexions n'est pas un pod mort, le tuer couperait les requêtes en cours |
| Disponibilité | `/readyz` | 200 quand le pod peut recevoir du trafic, **503 dès le début de l'arrêt** — l'équilibreur le retire avant que la première connexion tombe                    |

Elles sont montées **avant la limitation de débit** (`http-kernel.ts#HttpKernel.setErrorRenderer`) : un kubelet qui sonde
toutes les secondes ne doit pas se faire limiter, puis déclarer le pod mort. Les chemins et
l'activation se règlent dans la configuration du module http (`config.ts`, `enabled` à `true` par
défaut).

```yaml
livenessProbe:
  { httpGet: { path: /livez, port: 5151 }, initialDelaySeconds: 10 }
readinessProbe: { httpGet: { path: /readyz, port: 5151 }, periodSeconds: 5 }
terminationGracePeriodSeconds: 30 # > durée du graceful shutdown (~mesurée < 1 s)
```

- `NF_BOOT_TIMEOUT_MS` (`reservedEnv.ts#RESERVED_ENV`) borne le temps de boot : si un module reste
  suspendu, le pod échoue vite au lieu de rester à moitié vivant.
- Le boot d'une application est dominé par l'import et l'instanciation de ses modules : un **pod
  réel** démarre nettement plus vite que l'application de démonstration du dépôt. Ajustez
  `initialDelaySeconds` en conséquence plutôt que de recopier une valeur.

## Sans conteneur — l'unité systemd générée

Sur un serveur Linux sans orchestrateur (VPS, machine nue, Raspberry Pi), c'est **systemd** qui
tient le rôle de l'orchestrateur : il lance le process au premier plan, le relance s'il tombe et
lui envoie `SIGTERM` à l'arrêt. `nodefony create app` génère l'unité qui va avec,
`deploy/systemd/<app>.service` — **Linux seulement** : systemd n'existe ni sous macOS ni sous
Windows.

Elle reprend le contrat de l'image, à l'identique : un utilisateur système dédié, le code à
`root`, seuls `var/` et `tmp/` inscriptibles, `NODE_ENV=production`, les secrets dans
`/etc/<app>.env` (lisible du seul root — la production n'a aucun fichier `.env`), la migration
avant le démarrage quand l'application a une base SQL, et un délai d'arrêt (`TimeoutStopSec=30`)
supérieur au drain du serveur. Un code de sortie `78` (configuration refusée) arrête les
relances : relancer ne la répare pas.

**La recette d'installation est écrite en tête du fichier** — construire dans un clone propre,
poser l'application sous `/opt/<app>`, écrire les secrets, déclarer l'unité :

```bash
sudo cp deploy/systemd/<app>.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now <app>
journalctl -u <app> -f
```

Le fichier appartient à l'application : chemins, utilisateur, ports sous 1024 se retouchent
dedans. Après une retouche, `systemd-analyze verify <app>.service` le relit.

> Avec **plusieurs** exemplaires derrière un équilibreur, retirer la ligne `ExecStartPre` : la
> migration se lance une seule fois, avant eux (`nodefony orm:migrate`), jamais dans chaque unité.
> Avec un **seul** exemplaire, la retirer au profit de `ddl: "migrate"` évite de charger
> l'application deux fois à chaque démarrage (page `migrations.md` de `@nodefony/drizzle`,
> section « Une seule machine »).

## Démarrer plus vite — le cache de compilation de Node

À chaque lancement, Node recompile le JavaScript de l'application et du framework. Node sait
garder ce travail sur disque et le reprendre au lancement suivant : c'est le **cache de
compilation**. Il s'allume par **une variable d'environnement, sans une ligne de code** :
`NODE_COMPILE_CACHE=<dossier>`. Il vaut pour tout ce que lance `node` : le serveur, et chaque
commande (`orm:migrate`, `orm:migrate:status`…).

Il ne rapporte que dans **un** décor : **une machine qui redémarre l'application SUR PLACE, avec un
dossier de cache qui persiste d'un lancement à l'autre**. Ailleurs, il coûte. Le framework ne
l'active donc pas de lui-même.

| Décor (mesuré)                                                  | Effet du cache                                        | Conduite             |
| --------------------------------------------------------------- | ----------------------------------------------------- | -------------------- |
| systemd sur Raspberry Pi 3 B+, carte SD, Node 26.15, à chaud    | **−35 %** sur `orm:migrate:status` (11,4 → 7,4 s)     | **l'activer**        |
| même Pi, juste après la mise sous tension                       | −4 % (12,6 → 12,1 s) : la lecture de la carte domine  | sans effet néfaste   |
| conteneur **neuf** (image distroless, Node 24.22)               | **+28 %** jusqu'à `/readyz` (1,9 → 2,5 s), +2 à 4 Mio | **ne pas l'activer** |
| même conteneur **redémarré sur place**, cache plein             | aucun gain mesurable, +3 à 7 Mio                      | sans intérêt         |
| poste de développement (Mac, Node 26.14), chargement du serveur | −10 % une fois rempli, +48 % au remplissage           | au choix             |

**Pourquoi un conteneur y perd.** Le premier lancement REMPLIT le cache, et le remplir coûte plus
que compiler sans cache. Node n'écrit le cache qu'à la **sortie** du processus : un pod neuf
(déploiement, montée en charge) paie le remplissage à chaque fois, puis jette le cache avec
lui. Ne posez donc pas `NODE_COMPILE_CACHE` dans une image ni dans un manifeste Kubernetes.

**Sur une machine à vous (systemd)**, le dossier doit être **inscriptible par l'utilisateur du
service**, et c'est la seule règle. L'unité générée rend tout le système en lecture seule
(`ProtectSystem=strict`) ; `CacheDirectory=` crée un dossier à lui et l'ouvre en écriture :

```ini
CacheDirectory=<app>
Environment=NODE_COMPILE_CACHE=/var/cache/<app>
```

- **Il se remplit à l'arrêt, pas au démarrage.** Après un premier `systemctl restart <app>`,
  `ls /var/cache/<app>` doit montrer des fichiers. Un arrêt brutal (`SIGKILL`, plantage)
  n'écrit rien.
- **Une commande lancée hors de l'unité** (`orm:migrate` au déploiement) n'en profite que si elle
  reçoit la même variable, sous le même utilisateur :
  `systemd-run --uid <app> -p Environment=NODE_COMPILE_CACHE=/var/cache/<app> …`.
- **Un dossier qui n'est pas inscriptible ne casse rien** : Node démarre sans cache, sans un mot.
  Vérifiez donc le contenu du dossier, jamais la seule présence de la ligne dans l'unité.

## 📖 Lexique

| Terme                                    | Ce que c'est                                                                                                         |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Premier plan** (_foreground_)          | Le process reste le process principal du conteneur. C'est lui que l'orchestrateur surveille et signale.              |
| **Arrêt gracieux**                       | Fermer les serveurs, laisser finir les requêtes en cours, puis sortir — au lieu d'être tué. Déclenché par `SIGTERM`. |
| **Sonde de vivacité** (_liveness_)       | Ce qui dit « ce pod est-il encore vivant ? ». S'il échoue, le pod est redémarré.                                     |
| **Sonde de disponibilité** (_readiness_) | Ce qui dit « ce pod peut-il recevoir du trafic ? ». S'il échoue, il est retiré du service sans être tué.             |
| **Forme exec**                           | `CMD ["a", "b"]` plutôt que `CMD a b` : sans shell intermédiaire, donc les signaux atteignent Node.                  |
| **Init**                                 | Un petit process parent (`--init`, `tini`) qui récolte les process orphelins et relaie les signaux.                  |

## ⚠️ Pièges

- **Un `&` ou un `CMD` en forme shell fait perdre les signaux.** Le process Node n'est alors plus
  le PID 1 : `docker stop` parle au shell, Node ne reçoit rien, et l'orchestrateur finit par tuer
  brutalement — au milieu des requêtes en cours.
- **Un `terminationGracePeriodSeconds` trop court annule l'arrêt gracieux.** Il doit dépasser la
  durée réelle de fermeture, sinon le `SIGKILL` arrive avant la fin et le bénéfice est perdu.
- **Ne pointez pas vos sondes sur une route applicative que vous écrivez vous-même** alors que
  `/livez` et `/readyz` existent : la vôtre ne saura pas répondre 503 pendant l'arrêt, et le pod
  continuera de recevoir du trafic qu'il ne peut plus servir. C'est exactement ce que `/readyz`
  fait, et qu'un `return 200` ne fait pas.
- **Écrire des journaux dans des fichiers, dans un conteneur, revient à les jeter.** Le système de
  fichiers est éphémère : la sortie standard est le seul chemin qui atteigne un collecteur.
- **Un démon qui n'a aucun handle actif sort tout seul.** `await new Promise(() => {})` ne retient
  pas Node : il faut un vrai handle — un consommateur, une socket, un minuteur.

## 🧪 Tests & couverture

Les chiffres exacts vivent dans la carte de l'aperçu, régénérée en comptant — jamais figés ici.

<!-- prettier-ignore -->
| Type | Où | Ce qui est prouvé |
| --- | --- | --- |
| Unitaires (signaux, CLI) | `nodefony` `Cli.test.ts` | les signaux attachés, le second signal qui coupe court, les codes de sortie |
| Unitaires (cluster) | `nodefony` `ClusterManager.test.ts`, `ClusterProbeAggregator.test.ts`, `ClusterRelay.test.ts` | la supervision des ouvriers, l'agrégation des sondes, le relais entre process |
| Intégration (CLI réelle) | `nodefony` `CliIntegration.test.ts`, `detachedStart.test.ts` | le démarrage effectif, et ce que le détachement change |
| Unitaires (unité systemd) | `nodefony` `appSystemdUnit.test.ts` | l'unité rendue : nom de l'application, contrat de l'image, migration selon la base, délai d'arrêt au-dessus du drain |

> Ce que ces tests ne couvrent **pas** : le comportement d'un orchestrateur réel. Le contrat
> « SIGTERM → arrêt propre » est vérifié sur le process ; ce que Kubernetes en fait dépend de vos
> `terminationGracePeriodSeconds` et de vos sondes.

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Guides](README.md) · [Toute la documentation](../index.md)
- 🗄️ **Ce que devient la persistance quand il y a plusieurs pods** :
  [`persistence.md`](./persistence.md)
- 🗝️ **Les sessions en cluster** (pourquoi `memory` ne convient plus) :
  [`session-storage.md`](./session-storage.md)
- ⚙️ **Surcharger la configuration sans reconstruire l'image** :
  [`configuration.md`](./configuration.md)
- 🔄 **Ce qui se passe pendant le boot que vous bornez** :
  [cycle de boot du Kernel](../architecture/cycle-boot-kernel.md)
- 📖 [Lexique général](../lexique.md) du framework.
