---
title: "Observabilité HTTP — journalisation de requête, corrélation, trace"
navTitle: Observabilité HTTP
lang: fr
module: "@nodefony/http"
topic: observabilite
section: "Cœur runtime"
audience: [developer, devops]
tags:
  [
    observabilite,
    log,
    requestId,
    correlation,
    trace,
    traceparent,
    audit,
    websocket,
  ]
version: "doc"
status: stable
updated: 2026-07-21
source: "src/packages/@nodefony/http/docs/observabilite.md"
coverageModule: http
coverageFiles: request-logger.ts,pretty-request-logger.ts,audit-logger.ts,requestId.ts,trace.ts,wsLogContent.ts
---

# Observabilité HTTP — journalisation de requête, corrélation, trace

> Ce que le module produit pour **voir** ce qui traverse le serveur : une ligne de log par requête
> (méthode, statut, durée, taille), un **identifiant de corrélation** (`requestId`) qui relie toutes
> les lignes d'une même requête — HTTP comme WebSocket —, et une **trace** W3C (`traceparent`) qui
> franchit les frontières de service. Cette page décrit ce que `@nodefony/http` **émet** ; pour savoir
> **où** partent ces lignes (stdout, fichier, Loki, OpenSearch), voir la page Syslog du cœur.

📍 [Documentation](../../../../../docs/index.md) › [@nodefony/http](index.md) › **Observabilité**

## 🧠 Le modèle mental — un fil rouge par requête

Le cœur de l'observabilité ici n'est pas « écrire des logs » — c'est **corréler**. Chaque requête reçoit
un `requestId` dès son entrée ; ce fil est ensuite **teinté** dans chaque ligne de log qu'elle produit,
partout dans la pile async, sans qu'on ait à le passer d'appel en appel. Le débogage cesse d'être « quelle
ligne appartient à quelle requête ? ».

```mermaid
flowchart LR
  CL["Client<br/>X-Request-Id<br/>traceparent"] --> ENTRY["Entrée<br/>requête"]
  ENTRY --> ID{"En-tête<br/>sûr ?"}
  ID -->|"oui"| ADOPT["Adopte<br/>le client"]
  ID -->|"non"| GEN["Génère<br/>un UUID v4"]
  ADOPT --> ALS["Bulle ALS<br/>.run()"]
  GEN --> ALS
```

Une fois la bulle posée, l'identifiant sert partout :

```mermaid
flowchart LR
  ALS["Bulle ALS"] --> LOGS["Chaque Pdu<br/>tagué requestId"]
  ALS --> CTRL["Controller, services<br/>lisent requestId"]
  LOGS --> SYS["Syslog (cœur)<br/>ring + drivers"]
```

L'entrée de requête produit aussi la réponse et la ligne de bilan :

```mermaid
flowchart LR
  ENTRY["Entrée requête"] --> RESP["Réponse HTTP<br/>echo X-Request-Id<br/>+ traceparent"]
  ENTRY --> LINE["1 ligne de bilan<br/>IRequestLogger"]
  LINE --> SYS["Syslog (cœur)<br/>ring + drivers"]
```

Trois idées portent tout le reste :

1. **Le `requestId` est le fil rouge.** Généré à l'entrée, adopté du client s'il est sûr, propagé par
   `AsyncLocalStorage` (ALS), réfléchi au client, écrit dans chaque log.
2. **Le format de la ligne de bilan est un choix d'opérateur.** Un même contrat (`IRequestLogger`) a
   trois implémentations livrées : verbeux (défaut), joli (dev), JSON (prod).
3. **Le module émet, Syslog achemine.** Ce module fabrique le contenu (ligne, `requestId`, `traceparent`)
   et le remet à `context.log()` ; le **backplane Syslog** décide où il part (page dédiée).

## 📖 Lexique

| Terme            | Sens                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `requestId`      | Identifiant unique d'une requête (UUID v4 par défaut). Corrèle toutes ses lignes de log. Stable de bout en bout.                     |
| `X-Request-Id`   | En-tête HTTP de **convention** (de-facto, non normalisé) portant le `requestId` : le client peut l'imposer, le serveur le réfléchit. |
| Corrélation      | Relier des lignes de log éparses à la **même** requête via une clé partagée (`requestId`, `pid`).                                    |
| ALS              | _AsyncLocalStorage_ : mémoire Node attachée au contexte d'exécution async — propage `requestId` sans le passer en argument.          |
| `RequestContext` | Façade Nodefony au-dessus de l'ALS : `getRequestId()`, `getAuthenticatedUser()`, `getUserId()`, `traceparent`.                       |
| `Pdu`            | _Process Data Unit_ : une entrée de log structurée (RFC 5424). Porte `requestId` + `pid`.                                            |
| Syslog           | Le hub de logs du cœur (ring buffer + drivers). Reçoit chaque `Pdu` — **page distincte**.                                            |
| `traceparent`    | En-tête **W3C Trace Context** : `version-traceId-spanId-flags`. Corrèle une requête à travers plusieurs services.                    |
| traceId / spanId | Identifiant global d'une trace (16 o) / d'un maillon (8 o) au sein de cette trace.                                                   |
| Access log       | Ligne récapitulative émise **en fin** de requête (méthode, statut, durée, `requestId`).                                              |
| Audit log        | Access log au format JSON canonique (1 objet/requête), destiné à l'ingestion machine (Loki/ELK/OTel).                                |
| Redaction        | Ne jamais journaliser un secret : `Authorization`/`Cookie` sont réduits à des **drapeaux de présence**.                              |
| Sampling         | N'écrire qu'une lecture réussie sur N, en gardant **toutes** les erreurs et **toutes** les modifications — levier perf du hot path.  |
| Phases / timing  | Découpage chronométré du pipeline (`resolve`, `action`…) ; alimente la durée et le waterfall du Suivi de requête.                    |

## Qu'est-ce que l'observabilité d'une requête ?

Imagine un colis dans un centre de tri. Sans **numéro de suivi**, chaque tapis roulant note « un colis
est passé » — mais personne ne peut reconstituer le trajet d'UN colis précis. Le `requestId` est ce
numéro de suivi : collé à l'entrée, il apparaît sur chaque scan, si bien qu'une recherche par numéro
rassemble toute l'histoire de la requête — l'authentification, la requête SQL lente, l'erreur finale.

Concrètement, l'observabilité de la couche HTTP répond à trois questions, et rien d'autre :

1. **Que s'est-il passé ?** — une ligne par requête : `GET 200 /api/x 12.3ms 127.0.0.1 [a1b2c3d4]`.
2. **Ces lignes vont-elles ensemble ?** — le `requestId` les relie ; le `pid` dit quel worker.
3. **Cette requête vient-elle d'ailleurs ?** — le `traceparent` W3C rattache la requête à une trace
   distribuée initiée par un service amont.

> [!NOTE]
> Cette page couvre ce que le module **produit**. La **destination** des logs (stdout cloud-native,
> fichier, Grafana Loki, OpenSearch) et le format RFC 5424 du `Pdu` appartiennent au backplane Syslog du
> cœur → [Journalisation (Syslog)](../../../../nodefony/docs/syslog.md).

## La vision Nodefony

Le différenciateur — **HTTP et WebSocket dans le même pipeline** — se retrouve dans l'observabilité :
un `requestId`, un `traceparent` et un contrat de logger **uniques** couvrent les deux transports.

**Le `requestId` est un citoyen du contexte, pas un décor.** Il naît dans le constructeur de base
`Context.requestId = randomUUID()` (`Context.ts#Context.csrfProtect`), voyage dans l'ALS via `RequestContext.run(...)`
(`http-kernel.ts#HttpKernel.configureRateLimit` pour HTTP, `http-kernel.ts#HttpKernel.finishWebsocket` pour WS), et se lit de n'importe où avec
`RequestContext.getRequestId()` — un controller, un service, un adapter ORM, sans jamais le threader.

**La ligne de bilan est branchable.** Le kernel ne code pas un format en dur : il consulte un
`IRequestLogger` (`IRequestLogger.ts#IRequestLogger`) résolu au boot depuis la config (`applyRequestLoggerFromConfig`,
`http-kernel.ts#HttpKernel.applyRequestLoggerFromConfig`), remplaçable à chaud par `httpKernel.setRequestLogger(...)` (`http-kernel.ts#HttpKernel.setRequestLogger`).
Trois formateurs sont livrés ; un quatrième maison s'écrit en implémentant l'interface.

**Zero Trust sur l'entrée cliente.** Un `X-Request-Id` fourni par le client finit réfléchi en réponse,
écrit dans les logs et propagé en ALS — donc une valeur non assainie ouvrirait log-injection (CR/LF) et
throw natif de `setHeader`. Nodefony **valide puis adopte, ou rejette** (`sanitizeRequestId`,
`requestId.ts#sanitizeRequestId`) : jamais nettoyer (masquerait l'abus), toujours retomber sur l'UUID serveur.

## 🚀 Démarrage rapide

Dans une application générée par `nodefony create app`, **l'observabilité est déjà là** : chaque requête
a son `requestId`, chaque réponse le réfléchit, chaque log le porte. On n'écrit que ses **écarts** — le
format de ligne — puis on lit le `requestId` là où on en a besoin.

### 1. Choisir le format des lignes de log

Le format est un choix d'opérateur (config d'app). Défaut `auto` : joli en dev, JSON en prod.

```typescript
// nodefony.config.ts — le format des lignes de log de requête
export default defineConfig((ctx) => ({
  log: {
    // "auto" (défaut) = pretty en dev / json en prod. On force ici JSON en prod
    // pour un pipeline d'ingestion (Loki/ELK) qui parse 1 objet par requête.
    requestFormat: ctx.isProd ? "json" : "pretty",
  },
  modules: ["@nodefony/http", "@nodefony/framework"],
}));
```

### 2. Lire le `requestId` dans un contrôleur

Rien à câbler : le `requestId` est déjà sur le contexte, et déjà réfléchi au client.

```typescript
// nodefony/controller/TraceController.ts — complet, compile tel quel
import { Controller, controller, Get } from "@nodefony/framework";
import type { Context } from "@nodefony/http";

@controller("/trace")
class TraceController extends Controller {
  constructor(context: Context) {
    super("TraceController", context);
  }

  @Get("/whoami")
  async whoami() {
    // Corrèle CETTE requête à toutes ses lignes de log ; aussi réfléchi au
    // client dans l'en-tête `X-Request-Id` de la réponse.
    const requestId = this.context?.requestId;
    this.log("handler atteint", "INFO"); // ← cette ligne portera le même requestId
    return this.renderJson({ requestId });
  }
}

export default TraceController;
```

### 3. Corréler un log métier hors du contrôleur (ALS)

Un service profond n'a pas le contexte sous la main. Il lit le `requestId` dans l'ALS — même valeur,
zéro argument à faire transiter.

```typescript
// nodefony/service/AuditTrail.ts — corréler un log métier via l'ALS
import { Service, RequestContext } from "nodefony";

class AuditTrail extends Service {
  record(action: string): void {
    // Même requestId que le controller, lu depuis l'AsyncLocalStorage.
    const requestId = RequestContext.getRequestId();
    this.log(`action=${action} req=${requestId ?? "-"}`, "NOTICE");
  }
}

export default AuditTrail;
```

### 4. Observer — la corrélation de bout en bout

```bash
# On impose notre propre requestId (client) — le serveur le réfléchit s'il est sûr.
curl -si http://127.0.0.1:5151/trace/whoami -H 'X-Request-Id: demo-abc-123' | grep -i x-request-id
# x-request-id: demo-abc-123

# Sans en-tête : le serveur génère un UUID v4 et le renvoie.
curl -si http://127.0.0.1:5151/trace/whoami | grep -i x-request-id
# x-request-id: 6f1c0d2e-...-...
```

Côté serveur, en dev (format `pretty`), les lignes de la même requête partagent le `[demo-abc]` :

```text
INFO  handler atteint                                    [demo-abc]
GET  200 /trace/whoami 3.1ms 127.0.0.1                   [demo-abc]
```

> [!TIP]
> Une valeur cliente **non sûre** (espace, CR/LF, non-ASCII, > 128 car.) est **rejetée** : le serveur
> garde son UUID et le renvoie. C'est voulu — voir Sécurité.

## 🏗️ Architecture interne

### Le `requestId` — génération, adoption, réflexion

| Étape               | Où                                                                                         | Comportement                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Génération          | `Context.requestId = randomUUID()` (`Context.ts#Context.csrfProtect`)                      | UUID v4 posé dans le constructeur de base — HTTP **et** WS.                                                                                                                             |
| Adoption HTTP       | `sanitizeRequestId(headers["x-request-id"])` (`HttpContext.ts#HttpContext.response`)       | Remplace l'UUID **si** la valeur cliente est sûre, sinon on garde l'UUID.                                                                                                               |
| Adoption WS         | `sanitizeRequestId(...)` au handshake (`WebsocketContext.ts#WebsocketContext.constructor`) | Même validation, stable sur toute la durée de la socket (handshake → close).                                                                                                            |
| Réflexion HTTP/1.1  | `Response.setHeader("x-request-id", …)` (`Response.ts#HttpResponse.setHeader`)             | Écrit dans `writeHead()`, sur **chaque** réponse.                                                                                                                                       |
| Réflexion HTTP/2    | `this.headers["x-request-id"] = requestId` (`http2/Response.ts#Http2Response.writeHead`)   | Sinon les réponses du port 5152 sortiraient sans corrélation.                                                                                                                           |
| ALS (HTTP)          | `RequestContext.run({ requestId, … })` (`http-kernel.ts#HttpKernel.configureRateLimit`)    | Ouvre la bulle → tout `Pdu` créé dedans est tagué.                                                                                                                                      |
| ALS (WS)            | `RequestContext.run({ requestId, … })` (`http-kernel.ts#HttpKernel.configureRateLimit`)    | Handshake **et** messages : la bulle ouverte à la connexion est reliée à chaque message par `AsyncResource.bind`, sinon l'identité résolue au handshake se perdrait au premier message. |
| Capture dans le log | `Pdu.requestId = Pdu.requestIdProvider?.()` (`Pdu.ts#Pdu.sysLogSeverity`)                  | Provider injectable branché sur l'ALS côté Node — 0 lecture côté navigateur.                                                                                                            |

> [!IMPORTANT]
> Les logs de **fin** de requête (bilan `req`, `onClose`) sont émis **hors** de la bulle ALS (déjà
> refermée). L'override `Context.log()` (`Context.ts#Context.log`) rouvre alors une micro-bulle depuis
> `this.requestId` pour que le `Pdu` capture quand même la corrélation — sinon la ligne d'entrée d'une
> trace serait la seule à ne PAS porter son `requestId`.

### La trace W3C — `traceparent`

Nodefony implémente **W3C Trace Context** (le code s'y réfère explicitement, `trace.ts`). À l'entrée :

- Un `traceparent` entrant **valide** est prolongé : on garde `version`/`traceId`/`flags` et on frappe
  un nouveau `spanId` (on est un maillon enfant) — `resolveTraceparent()` (`trace.ts#resolveTraceparent`).
- Absent ou malformé → on **forge** une trace neuve (`00-<traceId>-<spanId>-01`, échantillonnée).
- La validation refuse `version=ff` et un `traceId`/`spanId` tout-à-zéro — `parseTraceparent()`
  (`trace.ts#parseTraceparent`), conforme à la spec (le récepteur NE DOIT PAS propager ces valeurs).

Le `traceparent` résolu est propagé en ALS **et** réfléchi sur la réponse HTTP (`context/http/Response.ts#HttpResponse.writeHead`). Côté
**WebSocket**, il est propagé en ALS mais **pas** réfléchi dans la réponse de handshake — la bibliothèque
`ws` n'expose pas proprement ce chemin (`http-kernel.ts#HttpKernel.finishTeardownHttp`) ; la corrélation reste visible côté serveur.

### Le contrat de logger — `IRequestLogger`

Le kernel tient un `IRequestLogger` singleton (`http-kernel.ts#HttpKernel.secContentTypeOptions`) et lui délègue le rendu de la ligne
de bilan, au teardown, via `Context.logRequest()` (`Context.ts#Context.logRequest`) côté HTTP et
`WebsocketContext.logRequest()` (`WebsocketContext.ts#WebsocketContext.logRequest`) côté WS. Le contrat a trois méthodes
(`IRequestLogger.ts#IRequestLogger`) :

- `renderHttp(context, error?)` → `{ text, severity, msgid }` remis à `context.log()`.
- `renderWebsocket(context, error?, acceptedProtocol?)` → idem pour le WS.
- `shouldSample?(context, error?)` — **portillon** évalué AVANT le rendu : `false` = ligne sautée sans
  aucune allocation ni `JSON.stringify` (levier perf du logger d'audit).

### La durée d'une requête — une horloge, mesurée partout

`durationMs` est **une seule valeur**, que lisent la ligne d'accès JSON, la ligne lisible du
développement, le profil du Studio et la trace verbose. Elle vient d'une horloge propre à chaque
requête (`Context.ts#Context.stopClock`) :

- **elle démarre** à la construction du contexte, dès que la requête atteint le noyau ;
- **elle s'arrête** au démontage, sur l'événement `close` de la réponse : le dernier octet vient
  d'être remis au système, ou le client est parti (`http-kernel.ts#HttpKernel.teardownHttp`).

Aucun lecteur ne relit l'horloge pour son compte : le journal et le Studio affichent la même durée
pour la même requête.

| Compté dans la durée                                   | Hors de la durée                                                           |
| ------------------------------------------------------ | -------------------------------------------------------------------------- |
| routage, pare-feu, session, action, rendu              | l'acceptation TCP et la négociation TLS                                    |
| l'écriture de la réponse, jusqu'au dernier octet remis | la lecture des en-têtes par Node, avant que la requête n'atteigne le noyau |
| l'attente d'un client lent qui lit la réponse          | ce qui suit le `close` : hooks `onAfterResponse` et `onFinish`             |

> [!NOTE]
> **Pourquoi jusqu'au dernier octet, et pas jusqu'à la fin de l'action ?** Parce que c'est la
> définition des outils qui liront cette ligne. OpenTelemetry ferme le span serveur sur `close`, et
> la métrique `http.server.request.duration` doit valoir la durée de ce span. nginx mesure
> `$request_time` jusqu'à l'écriture du journal, une fois les derniers octets envoyés. Un p99 de
> l'application se compare ainsi directement à celui du proxy placé devant elle. Le travail du
> serveur seul, hors réseau, se lit dans les **phases**.

Trois cas à connaître :

- **Un flux** (SSE, téléchargement long) dure ce que dure le flux, comme chez nginx.
- **Un client parti avant la fin** (statut `499`) : la durée court jusqu'à son départ.
- **WebSocket** : la ligne d'accès d'un handshake porte la durée du handshake, pas celle de la
  connexion. Chaque invocation du pont RPC a sa propre horloge, dans son profil
  (`FrameProfile.ts#FrameProfile.stopClock`).

#### Deux niveaux de mesure : la durée, puis les phases

| `timing.enabled` | Durée (`durationMs`)         | Phases (waterfall) | Pour quoi                                               |
| ---------------- | ---------------------------- | ------------------ | ------------------------------------------------------- |
| `null` (défaut)  | partout, production comprise | hors production    | le cas courant                                          |
| `true`           | partout                      | partout            | un diagnostic à chaud en production                     |
| `false`          | nulle part                   | nulle part         | un banc qui veut le coût du pipeline sans aucune mesure |

La règle a une seule implémentation (`timingMode.ts#resolveTimingMode`). La durée coûte deux lectures
d'horloge par requête ; les phases, une lecture par borne, un tableau et un index par requête. C'est
pourquoi seules les phases restent coupées en production.

La trace verbose (`timing.verbose`) nomme les deux grandeurs côte à côte :
`TRACE phases [total 15.25ms · Σ 12.80ms] parse=0.50ms · action=12.30ms`. Le total est la durée de la
requête, Σ la somme des phases : l'écart montre le temps passé hors de toute phase, envoi au client
compris.

### La trace des frames WebSocket

Chaque frame WS (RECEIVE / SEND / BROADCAST) peut être tracée pour le Suivi de requête (Studio). Le
formatage du contenu est **pur** et **borné** — `formatWsLogContent()` (`wsLogContent.ts#formatWsLogContent`), appelé par
`WebsocketContext.logMessageContent()` (`WebsocketContext.ts#WebsocketContext.logMessageContent`) :

- `string` → tronquée à `WS_LOG_CONTENT_CAP` (4096, `wsLogContent.ts#WS_LOG_CONTENT_CAP`) + ellipse.
- **binaire** (Buffer, ArrayBuffer, TypedArray, Blob, `Buffer[]`) → résumé `[binary N B]`, **jamais**
  sérialisé (`binaryByteLength()`, `wsLogContent.ts#binaryByteLength`) — un dump `{"0":..,"1":..}` serait énorme et faux.
- objet « JSON » → `JSON.stringify` compact tronqué, repli `String(...)` sur cycle/`bigint`.

Le tout est **gaté hors production** : `logMessageContent` court-circuite avant toute construction de
chaîne quand l'env est `production` (`WebsocketContext.ts#WebsocketContext.broadcast`) → 0 surcoût sur le hot path WS.

## ⚙️ Configuration

Deux réglages d'app, côté cœur : le format des lignes (bloc `log`) et ce que le chronométrage mesure
(bloc `timing`).

| Option              | Type                                      | Défaut | Effet                                                                                                                                                                          |
| ------------------- | ----------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `log.requestFormat` | `auto` \| `default` \| `pretty` \| `json` | `auto` | Format de la ligne de bilan. `auto` = pretty en dev / json en prod (`schema.ts#serverSchema`).                                                                                 |
| `timing.enabled`    | `boolean` \| `null`                       | `null` | `null` : durée partout, phases hors production. `true` : phases aussi en production. `false` : ni durée ni phases. Surchargeable sans redéployer : `NF__APP__TIMING__ENABLED`. |

Une clé inconnue sous `timing` (`timing: { enable: false }`) arrête le démarrage en la nommant : retirée
en silence, elle laisserait l'horloge allumée chez qui croit l'avoir coupée.

`auto` est résolu au boot selon l'environnement (`applyRequestLoggerFromConfig`, `http-kernel.ts#HttpKernel.applyRequestLoggerFromConfig`) :

| Valeur    | Formateur              | Rendu                                                                                                                 |
| --------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `pretty`  | `PrettyRequestLogger`  | 1 ligne colorée `GET 200 /x 12.3ms 127.0.0.1 [a1b2c3d4]` (`pretty-request-logger.ts#PrettyRequestLogger.renderHttp`). |
| `json`    | `JsonAuditLogger`      | 1 objet JSON canonique par requête (`audit-logger.ts#JsonAuditLogger`).                                               |
| `default` | `DefaultRequestLogger` | Format legacy verbeux `URL : … FROM : … ID : <uuid>` (`request-logger.ts#DefaultRequestLogger.renderHttp`).           |

Le **réglage fin** du journal des requêtes se déclare sous `log.requestLogger` (type `RequestLoggerConfig`,
`types.ts#RequestLoggerConfig`), lu au démarrage. `exclude` vaut pour les trois formats, les autres clés
pour le logger JSON :

```typescript
log: {
  requestFormat: "json",
  requestLogger: { sampleRate: 20 }, // une lecture réussie sur 20
},
```

| Clé             | Défaut | Effet                                                                                                  |
| --------------- | ------ | ------------------------------------------------------------------------------------------------------ |
| `sampleRate`    | `1`    | N'écrire qu'une lecture réussie sur N. Erreurs, `status >= 400` et modifications toujours écrites.     |
| `nominal`       | `auto` | Audit des lectures réussies : `auto` = coupé quand `log.driver` vaut `null`, `always`/`never` = forcé. |
| `includeStack`  | `null` | Pile d'appels des erreurs ; `null` = selon l'environnement, jamais en production.                      |
| `maxCauseDepth` | `5`    | Profondeur maximale de la chaîne `Error.cause`.                                                        |
| `exclude`       | `[]`   | Préfixes de chemin dont les lectures réussies ne sont pas écrites, dans les trois formats.             |

Une clé mal orthographiée arrête le démarrage en la nommant. Le logger se pose aussi
**programmatiquement** — `httpKernel.setRequestLogger(new JsonAuditLogger({ sampleRate: 10 }))` (options :
`JsonAuditLoggerOptions`, `audit-logger.ts#JsonAuditLoggerOptions`) — et cet override gagne toujours sur la config.

### Retirer un chemin bavard du journal — `exclude`

Un flux vidéo HLS demande un segment toutes les deux à six secondes et par spectateur, une sonde
de santé toutes les quelques secondes : ces lectures noient le journal sans rien apprendre.
`exclude` les retire, et seulement elles :

```typescript
log: {
  requestLogger: { exclude: ["/hls", "/media/"] },
},
```

- `"/hls"` couvre `/hls` et tout ce qui est dessous (`/hls/live/seg-0001.ts`), jamais `/hlsx` ;
  `"/media/"` couvre seulement ce qui est sous `/media/`. Le chemin comparé est celui que lit le
  routeur, normalisé : `/api/../hls/a.ts` y arrive déjà résolu en `/hls/a.ts`.
- Une requête d'un chemin exclu reste écrite quand elle échoue (exception, `status >= 400`, appel
  RPC en échec) ou qu'elle modifie (`POST`, `PUT`, `PATCH`, `DELETE`) — la même règle que
  l'échantillonnage (`audit-logger.ts#alwaysAudited`).
- Les préfixes sont compilés au démarrage en une seule expression : un test par requête
  (`request-log-filter.ts#compilePathPrefixes`). Sans `exclude`, rien ne s'ajoute au chemin d'une
  requête.
- Un préfixe qui ne commence pas par `/` arrête le démarrage.
- `exclude` agit sur le logger posé par la configuration ; un logger posé par `setRequestLogger`
  le remplace, exclusion comprise.

## 🧰 Les trois formateurs (et le contrat)

Choisir en cinq secondes :

| Formateur              | Quand                  | Coût                                   | Sortie                                 |
| ---------------------- | ---------------------- | -------------------------------------- | -------------------------------------- |
| `PrettyRequestLogger`  | Développement          | quelques strings/req (chemin terminal) | 1 ligne colorée lisible à l'œil.       |
| `JsonAuditLogger`      | Production / ingestion | 1 objet + 1 `JSON.stringify`/req       | 1 PDU JSON parsable par Loki/ELK/OTel. |
| `DefaultRequestLogger` | Compat legacy          | 0 allocation (singleton stateless)     | Format historique coloré multi-champs. |

### `PrettyRequestLogger` — une ligne pour l'humain

Le plus grand gain en dev : `méthode statut url durée remote [id]`, avec couleur du statut (vert 2xx,
jaune 4xx, rouge 5xx — `colorizeStatus()`, `pretty-request-logger.ts#colorizeStatus`) et `requestId` tronqué aux 8
premiers caractères (`shortId()`, `pretty-request-logger.ts#shortId`). La durée est celle de l'horloge de
la requête, la même que dans la ligne JSON (`pretty-request-logger.ts#formatDuration`) ; `---` quand
`timing.enabled` vaut `false`.

### `JsonAuditLogger` — un PDU par requête, pour la machine

Émet un `AuditLogEntry` canonique (`audit-logger.ts#AuditLogEntry.ts`) : `ts`, `requestId`, `userIdentifier` (appelant authentifié, posé par le pare-feu sur `context.userIdentifier`), `type`, `method`,
`url`, `status`, `durationMs`, `remoteAddress`, `host`, `userAgent`, phases, erreur enrichie (nom, code,
`errorType`, `cause` bornée à 5, stack **dev seulement**). Deux propriétés majeures :

- **Redaction par construction** : `Authorization` et `Cookie` ne sont **jamais** sérialisés — seuls des
  drapeaux `hasAuthorization`/`hasCookie` le sont (`audit-logger.ts#AuditLogEntry.hasCookie`).
- **Sampling déterministe** : `shouldSample()` (`audit-logger.ts#JsonAuditLogger.shouldSample`) garde 1 lecture réussie sur N,
  par un compteur, sans RNG. Il n'écarte **jamais** une erreur, un `status >= 400`, ni une
  **modification** — méthode non sûre au sens de la RFC 9110 §9.2.1 : `POST`, `PUT`, `PATCH`,
  `DELETE`, ou toute méthode d'extension (`methods.ts#isSafeMethod`). L'échantillonnage réduit le volume des
  lectures ; une écriture n'est pas du volume, c'est l'action qu'on cherche après coup (qui a
  supprimé quoi, et quand). La même règle vaut quand l'audit nominal est coupé (`nominal`).
  Un appel RPC fait exception : gRPC transporte tout en `POST`, la méthode n'y dit donc rien ;
  seul son code d'échec le garde, un appel réussi reste échantillonné.
- **Durée présente en production** : `durationMs` est la durée de la requête, de son arrivée au
  dernier octet de la réponse, en millisecondes. C'est la même valeur que dans le Studio (voir
  [La durée d'une requête](#la-durée-dune-requête--une-horloge-mesurée-partout)). Le détail par phase
  (`phases`) reste réservé au développement, ou à `timing.enabled: true`.

Destinée à une machine, cette ligne se lit dans un outil d'observabilité : une application générée
livre deux **tableaux de bord d'exemple** (Grafana sur Loki, OpenSearch Dashboards) sous
`docker/examples/dashboards/`, à importer. Côté OpenSearch, le transport range la ligne sous
`http.*` (statut, famille, chemin, durée) par un pipeline d'ingestion — la page Syslog du cœur le
détaille.

### `DefaultRequestLogger` — le format legacy

Singleton sans état, 0 allocation par requête (`request-logger.ts#DefaultRequestLogger.renderHttp`). Conserve le format historique
`URL : … FROM : … ORIGIN : … ID : <uuid>`, avec `Accept-Protocol` en plus côté WebSocket.

### Écrire son propre formateur

Implémenter `IRequestLogger` (`IRequestLogger.ts#IRequestLogger`) et l'injecter — NCSA Common Log Format, syslog RFC
5424 texte, OpenTelemetry logs… `httpKernel.setRequestLogger(monLogger)` (`http-kernel.ts#HttpKernel.setRequestLogger`). Les trois
formateurs et le type sont exportés depuis `@nodefony/http` (`index.ts`).

## 🔐 Sécurité

Le `requestId` client est le seul intrant **non fiable** de cette page, et il touche trois surfaces
sensibles à la fois — d'où une validation stricte.

<!-- prettier-ignore -->
| Menace | Vecteur | Défense |
| --- | --- | --- |
| Log injection (CR/LF) | `X-Request-Id: a\r\nFAKE LINE` écrit tel quel dans les logs | Allowlist `[A-Za-z0-9._-]{1,128}` (`requestId.ts#SAFE_REQUEST_ID`) — CR/LF exclus. |
| Response splitting / DoS | Caractère de contrôle / non-ASCII → throw `setHeader` natif (500) | Même allowlist ; valeur non conforme **rejetée**, pas nettoyée — `sanitizeRequestId()` (`requestId.ts#sanitizeRequestId`). |
| Log flooding | `X-Request-Id` géant | Borne `MAX_REQUEST_ID_LENGTH = 128` (`requestId.ts#MAX_REQUEST_ID_LENGTH`). |
| Fuite de secret dans l'audit | `Authorization` / `Cookie` sérialisés dans le log JSON | Drapeaux de présence seuls — valeurs jamais écrites (`audit-logger.ts#JsonAuditLogger.renderHttp`). |
| Fuite de stack en prod | `error.stack` dans les logs d'audit publics | `includeStack` par défaut `false` en production (`audit-logger.ts#JsonAuditLogger`). |

> [!WARNING]
> On **rejette** plutôt que d'assainir un `requestId` invalide : nettoyer donnerait au client un faux
> contrôle sur l'identifiant et masquerait la tentative d'abus (`requestId.ts#sanitizeRequestId`).

## ⚡ Performance & mémoire

La ligne de bilan et la corrélation sont sur le **chemin chaud** : leur coût est multiplié par le RPS.
Les choix visibles dans le code :

- **`requestId` gratuit à l'entropie** — `randomUUID()` de Node met en cache l'entropie (128 UUID/appel
  système) ; les ids W3C amortissent de même via un pool de 4096 o (`randomHex()`, `trace.ts#randomHex`).
- **Provider ALS lu paresseusement** — un `Pdu` hors bulle ne paie que 1 test de référence ; le provider
  reste `null` côté navigateur/debugbar (`Pdu.ts#guid`) → 0 lecture, 0 allocation.
- **Sampling avant rendu** — `shouldSample()` saute la requête **avant** `renderHttp` : 0 objet, 0
  `toISOString`, 0 `JSON.stringify`, 0 `Pdu` au ring (`audit-logger.ts#JsonAuditLogger.shouldSample`).
- **Audit nominal coupable** — l'option `nominal` coupe le log des lectures réussies si le sink texte est `null`
  (l'entrée n'atteindrait aucune destination) — ~5,9 % du profil CPU récupérés (`audit-logger.ts#JsonAuditLoggerOptions.sampleRate`).
- **Durée : deux lectures d'horloge, rien d'autre** — `performance.now()` à l'entrée et au `close`,
  quelques dizaines de nanosecondes chacune, deux nombres sur le contexte, aucune structure allouée
  (`Context.ts#Context.stopClock`). C'est un ordre de grandeur de moins que la date et la sérialisation
  JSON de la ligne d'accès qu'elle complète, et c'est trop petit pour qu'un banc de débit le distingue
  de son bruit. Les phases, elles, restent coupées en production.
- **Trace des frames WS gatée en prod** — `logMessageContent()` court-circuite avant toute construction
  de chaîne hors dev (`WebsocketContext.ts#WebsocketContext.logMessageContent`) ; les events lifecycle ne créent aucun `Pdu` en production, et ne sont que DEBUG hors production (`Context.ts#lifecycleEventLogging`).

Gate mémoire avant tout commit touchant le pipeline : `npm run test:memory` (skill
`nodefony-check-memory-health`). Rejouer les chiffres de charge : skill `nodefony-load-test`.

## 📡 Observabilité — Studio

Le `requestId` est la **clé de jointure** de l'admin Studio (dev). Les écrans et le data plane :

<!-- prettier-ignore -->
| Surface | Route / endpoint | Ce qu'on y voit |
| --- | --- | --- |
| **Suivi de requête** (`TraceView`) | `/nodefony/syslog/api/logs/search?requestId=…&order=asc` | Toutes les lignes corrélées + le profil serveur (phases, requêtes SQL). |
| **Logs** (stream) | data plane syslog | Le flux de logs live, filtrable. |
| **Audit** | écran Audit | Les événements d'audit persistés. |
| **Profiler** (dev) | `/nodefony/profiler/api/{requestId}` (`ProfilerAdminApi.ts#createProfilerAdminApi`) | Le profil complet (waterfall des phases) d'une requête donnée. |

Le profiler indexe ses instantanés par `requestId` (`Profiler.ts#Profiler.collect`) ; la debug bar lit le
`X-Request-Id` de son propre appel AJAX et va chercher le profil (`Profiler.ts#ProfilePhase`). Le profiler n'est
instancié **qu'en dev** (fuite d'info + coût en prod).

> [!NOTE]
> Les **sondes de santé** `/livez` / `/readyz` court-circuitent le pipeline : elles n'émettent **aucune**
> ligne de log par sonde (un journal par battement du kubelet serait un amplificateur). Détail dans
> [Serveurs](servers.md).

## 📜 Normes appliquées

<!-- prettier-ignore -->
| Domaine | Norme | Ancrage |
| --- | --- | --- |
| W3C Trace Context (`traceparent`) | W3C Trace Context | `resolveTraceparent()` (`trace.ts#resolveTraceparent`), `parseTraceparent()` (`trace.ts#parseTraceparent`) |
| Sûreté des valeurs d'en-tête (field-value) | RFC 9110 §5.5 | `sanitizeRequestId()` allowlist (`requestId.ts#sanitizeRequestId`) |
| En-têtes trop volumineux / borne | anti-abus (log flooding) | `MAX_REQUEST_ID_LENGTH` (`requestId.ts#MAX_REQUEST_ID_LENGTH`) |
| Log structuré (PDU, sévérités) | RFC 5424 | `Pdu` + `requestId`/`pid` (`Pdu.ts#Pdu.requestId`) |
| Sévérité dérivée du statut HTTP | RFC 9110 (catégories) | `severityFromStatus()` (`audit-logger.ts#severityFromStatus`) |
| Durée d'une requête serveur | OpenTelemetry, conventions sémantiques HTTP (`http.server.request.duration`, stable) | fin sur le `close` de la réponse (`Context.ts#Context.stopClock`) |
| Non-journalisation des secrets | OWASP (logging) | redaction présence-only (`audit-logger.ts#JsonAuditLogger.renderHttp`) |

> `X-Request-Id` n'est **pas** un en-tête normalisé (convention de-facto) ; c'est la **valeur** qu'il
> transporte qui est soumise à la sûreté RFC 9110 §5.5.

## ⚠️ Pièges (symptôme → cause → correction)

| Symptôme                                            | Cause                                                                              | Correction                                                                                        |
| --------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Le `X-Request-Id` que j'envoie n'est pas réfléchi   | Valeur non conforme (espace, CR/LF, non-ASCII, > 128) → **rejetée**                | Utiliser `[A-Za-z0-9._-]{1,128}` (UUID/nanoid/traceparent OK) — sinon UUID serveur                |
| Les logs de fin de requête n'ont pas de `requestId` | Ils sont émis hors bulle ALS                                                       | Déjà géré : l'override `log()` rouvre une micro-bulle (`Context.ts#Context.log`)                  |
| Réponse HTTP/2 sans `x-request-id`                  | Chemin de réponse h2 distinct du 1.1                                               | Déjà géré (`http2/Response.ts#Http2Response.writeHead`) — le port 5152 réfléchit aussi            |
| `durationMs: null` dans chaque ligne d'accès        | L'application a posé `timing.enabled: false` (ou `NF__APP__TIMING__ENABLED=false`) | Retirer ce réglage : la durée est mesurée par défaut, production comprise                         |
| La durée dépasse largement la somme des phases      | Temps passé hors de toute phase : envoi à un client lent, flux encore ouvert       | Attendu — la durée va jusqu'au dernier octet remis ; le travail du serveur se lit dans les phases |
| `phases` absent des lignes de production            | Les phases sont réservées au développement (coût par borne)                        | `NF__APP__TIMING__ENABLED=true` le temps d'un diagnostic, puis le retirer                         |
| Pas de `traceparent` renvoyé sur un WebSocket       | `ws` n'expose pas l'écriture d'en-tête au handshake                                | Attendu — la trace WS reste propagée en ALS (`http-kernel.ts#HttpKernel.handleWebsocket`)         |
| Frame WS binaire loggée en `{"0":..,"1":..}`        | Sérialisation naïve d'un Buffer                                                    | Déjà géré : résumé `[binary N B]` (`wsLogContent.ts#formatWsLogContent`)                          |
| Le format de log ne change pas malgré la config     | Un `setRequestLogger(...)` programmatique gagne sur la config                      | L'override est volontaire (last setter wins) — retirer l'appel, ou le régler                      |
| Logs d'audit trop volumineux en prod                | `stack` sérialisée, ou 100 % des 2xx audités                                       | `includeStack:false` (défaut prod) + `log.requestLogger.sampleRate`                               |
| `Authorization`/`Cookie` attendus dans le log JSON  | Redaction : jamais sérialisés                                                      | Par conception — lire les drapeaux `hasAuthorization`/`hasCookie`                                 |

## 🧪 Tests & couverture

Les chiffres exacts vivent dans la carte de tests de cette page (régénérée depuis vitest, jamais figés
dans le Markdown).

| Type                   | Où                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------- |
| Unitaire — `requestId` | `unit/requestId.test.ts` — allowlist Zero Trust (CR/LF, non-ASCII, longueur, rejet vs nettoyage)         |
| Unitaire — formateurs  | `unit/RequestLogger.test.ts` (format legacy), `unit/PrettyRequestLogger.test.ts` (ligne colorée + durée) |
| Unitaire — audit       | `unit/AuditLogger.test.ts` — forme JSON, redaction, sévérité par statut, sampling, `cause`               |
| Unitaire — trace WS    | `unit/wsLogContent.test.ts` — binaire résumé, troncature, objets JSON, cycles                            |
| Intégration — trace WS | `websockets/websocket-trace-logging.test.ts` — frames RECEIVE/SEND corrélées `requestId`, cap, binaire   |
| Intégration — santé    | `http/health.test.ts` — sondes hors pipeline (pas de log par sonde, pas de `Set-Cookie`)                 |

Ce qui **manque** aujourd'hui : pas de banc unitaire isolé pour `trace.ts` (`resolveTraceparent`/
`parseTraceparent` sont exercés indirectement via les tests HTTP `traceparent` et `httpKernel`), et pas de
test dédié à la bascule `applyRequestLoggerFromConfig` par environnement (`auto` → pretty/json) — le
comportement est couvert transitivement par les tests de format.

Suites : `npm test` (unitaires), `npm run test:integration` (serveur requis). Couverture :
`npm run coverage` dans `@nodefony/http` — le pourcentage vit dans le rapport vitest, jamais figé ici.
Skills associés : `nodefony-check-memory-health`, `nodefony-load-test`, `nodefony-security-review`.

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [@nodefony/http — vue du module](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Serveurs](servers.md) · [Sessions](session.md)
- Brancher un outil de traçage (OpenTelemetry, Datadog) sur le cycle de chaque requête → [Canal de diagnostic](diagnostics-channel.md)
- Où partent les logs (stdout, fichier, Loki, OpenSearch) + format RFC 5424 → [Journalisation (Syslog)](../../../../nodefony/docs/syslog.md)
- Le trajet complet d'une requête (où s'insèrent corrélation et trace) → [pipeline-requete](../../../../../docs/architecture/pipeline-requete.md)
- Sondes de santé et arrêt gracieux → [Serveurs](servers.md)
- Configuration d'application (`defineConfig`, `use`, `log`) → [configuration](../../../../../docs/guides/configuration.md)
- Zones, authentification et audit applicatif par-dessus → [Firewall](../../security/docs/firewall.md)
