# Zones du pare-feu et temps réel — qui joint quoi, et comment traverser

> Chargé depuis `SKILL.md` §2. Décision qui fait foi : ADR-0022 §11 (« Une socket par
> zone »), dans la documentation du framework.

## 0. Une socket par zone

Une connexion ouverte par la route WebSocket d'un contrôleur atteint aussi les canaux, actions et
entrées des AUTRES contrôleurs temps réel dont la route WebSocket est dans la même zone (hors de
toute zone, ceux qui sont hors zone se partagent de même). L'autre contrôleur est créé à la
première demande de cette connexion, jamais à l'ouverture. Ce qui reste à SA route seule :

- seuls les noms **déclarés sans instance** se partagent : les décorés (`@RealtimeChannel`,
  `@RealtimeAction`, `@RealtimeInbound`) et, pour un contrôleur à contrat, les actions listées par
  `static readonly serverMethods = { … } satisfies ContractMethodNames<C>` (→ `contrat.md`) — un
  nom produit par une surcharge SEULE (`realtimeActions()` sans cette table,
  `realtimeInbound()`, `createRealtimeChannel()`) ne sert que la route de son contrôleur — une
  table d'actions non listée dans une zone partagée est signalée par un WARNING au démarrage ;
- un contrôleur dont une route WebSocket a des **paramètres**, une **garde propre**
  (`@IsGranted`, `@RequireScope`, `@RequireAuthentication`), contourne le pare-feu, ou tombe
  dans **deux zones**, ou qui définit **`initialize()`** : il ne joint ni n'est joint ;
- un nom déclaré par **deux contrôleurs** d'une même zone n'est partagé par aucun : une ERROR au
  démarrage nomme les deux classes, chacun le garde pour sa route. Renomme l'un des deux.

Un refus `unknown` en développement dit, quand c'est le cas, dans quelle zone le canal est servi.

**Côté page** : UNE `url` par zone — la route WebSocket de n'importe quel contrôleur de la zone ;
deux `url` d'une même zone feraient deux sockets (`shared()` partage par adresse). Typer :
`NodefonySocket.fromContract<TvContract & AmpliContract>({ url, shared: true })` ; tenir :
`socket.hold()` (→ `nodefony-client`).

**Le voir avant de le supposer** : `npx nodefony inspect realtime [filtre]` rend, nom par nom, la
zone, la serrure (`lock`) et la portée (`reach`) — `--json` pour toutes les colonnes, le
contrôleur et ses routes compris. La serrure vient du verrou lui-même : `rôles de la zone X` quand
la zone tranche le rôle, `rôles X` quand le nom le tranche, `libre` quand rien ne garde.

| `reach`                          | Ce que ça veut dire                                                |
| -------------------------------- | ------------------------------------------------------------------ |
| `toute la zone`                  | toute socket ouverte par une route de la zone l'atteint            |
| `sa route : seul de sa zone`     | aucun autre contrôleur temps réel dans la zone : rien à partager   |
| `sa route : garde propre`        | `@IsGranted`/`@RequireScope`/`@RequireAuthentication` sur sa route |
| `sa route : paramètres`          | route WebSocket à paramètres : sa zone dépend de la requête        |
| `sa route : hors pare-feu`       | route en `bypassFirewall`                                          |
| `sa route : deux zones`          | ses routes WebSocket tombent dans deux zones                       |
| `sa route : zone non calculable` | zone d'hôte, ou configuration du pare-feu invalide                 |
| `sa route : initialize()`        | la classe définit `initialize()`                                   |
| `sa route : nom en double`       | un autre contrôleur de la zone déclare le même nom (ERROR au boot) |
| `sa route : fabrique surchargée` | motif d'une classe qui surcharge `createRealtimeChannel`           |
| `sa route : protocole`           | entrée au nom du protocole (`ping`…), retirée                      |
| `injoignable : aucune route WS`  | contrôleur temps réel sans route `WEBSOCKET`                       |

## 1. Les rôles de la zone s'appliquent au temps réel

- **Sans décision de RÔLE, les rôles de la ZONE s'appliquent** — comme une route HTTP sans
  `@IsGranted`. Une socket ouverte par une zone qui exige `ROLE_ADMIN` ne lit, n'écrit et
  n'appelle rien qui ne porte pas lui-même `roles` : un `ROLE_USER` y est refusé même sur un canal
  sans politique. Une politique `roles: [...]` tranche à la place de la zone ; `authenticated`,
  `scopes`, `allow` ou `roles: []` ne tranchent pas le rôle, la zone s'y ajoute.
- **`subscribe`, `unsubscribe`, `ping` et `api.request` sont RÉSERVÉS** : ce sont les noms du
  protocole. Une **entrée** (`@RealtimeInbound`) qui en porte un est ignorée, avec une ERROR au
  démarrage qui demande de la renommer — la notification `ping` est le battement, elle passe sans
  contrôle. Une **action** de même nom reste permise : c'est une requête, jugée.

## 2. Entre deux zones, le serveur relaie

Une socket entrée par la zone `maison` ne lit jamais un canal de la zone `admin` : la preuve plus forte
qu'`admin` peut exiger serait contournée par un cookie entré ailleurs. Pour faire traverser une
information, un service écoute le canal source (`getRealtimeHub().listen("net:alerts", …)`)
et republie ce qui doit passer dans un canal de l'autre zone (`hub.publish("maison:alerts", résumé)`),
qui garde sa propre politique : seul le résumé traverse.

`listen` est une écoute passive : il ne fait pas exister le canal pour les autres. Sinon, le
navigateur ouvre une socket par zone, ou la configuration met les deux routes dans la même zone.

## 3. Voisins

| Besoin                                                       | Skill                      |
| ------------------------------------------------------------ | -------------------------- |
| Déclarer une zone, son motif, ses rôles par défaut           | `nodefony-protect-route`   |
| Relire un relais entre zones avant de dire « fait »          | `nodefony-security-review` |
| Un compte refusé sans raison visible, une ERROR au démarrage | `nodefony-troubleshoot`    |
| Ouvrir une socket par zone côté navigateur                   | `nodefony-client`          |
