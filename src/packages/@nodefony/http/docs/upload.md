---
title: "Upload & corps de requête — multipart, JSON, bornes de payload"
navTitle: "Upload & corps de requête"
lang: fr
module: "@nodefony/http"
topic: upload
section: "Cœur runtime"
audience: [developer]
tags:
  [
    upload,
    multipart,
    busboy,
    body,
    json,
    urlencoded,
    xml,
    payload,
    413,
    fichiers,
  ]
version: "doc"
status: stable
updated: 2026-07-21
source: "src/packages/@nodefony/http/docs/upload.md"
coverageModule: http
coverageFiles: context/http/Request.ts,context/http/parser.ts,service/upload/upload-service.ts,interfaces/IUpload.ts,config/config.ts
---

# Upload & corps de requête — multipart, JSON, bornes de payload

> Ce qui arrive après le `?` de l'URL : le **corps** d'une requête `POST`/`PUT`/`PATCH`/`DELETE`. Selon
> son `Content-Type`, Nodefony le parse de quatre façons — JSON, formulaire urlencodé, XML, ou
> **multipart** (les fichiers uploadés) — et le pose là où ton contrôleur le lit. Cette page décrit ce
> parsing, comment on accède aux **champs** et aux **fichiers**, l'API d'un fichier uploadé
> (`nom`, `taille`, `mimetype`, `move`), et les **deux budgets de taille** qui protègent le processus
> d'un corps trop gros. Chaque fait est ancré sur le code.

📍 [Documentation](../../../../../docs/index.md) › [@nodefony/http](index.md) › **Upload & corps de requête**

## 🧠 Le modèle mental — un corps, quatre parsers, deux budgets

Le corps d'une requête n'est **jamais** interprété par le serveur ni par le routeur : c'est
`HttpRequest` qui, selon le `Content-Type`, choisit **un** parser et remplit deux emplacements que ton
contrôleur consomme — `body` (les champs) et `files` (les fichiers).

```mermaid
flowchart TD
  REQ["POST / PUT / PATCH / DELETE<br/>+ Content-Type"] --> RT["HttpRequest.parseRequest()"]
  RT -->|"application/json · *+json"| J["ParserJson"]
  RT -->|"x-www-form-urlencoded"| Q["ParserQs"]
  RT -->|"application/xml · text/xml"| X["ParserXml"]
  RT -->|"multipart/form-data"| M["busboy → disque (temp)"]
  RT -->|"text/* · autre · sans Content-Type"| B["ParserRaw"]
  J --> QP["body<br/>@Body() · this.body"]
  Q --> QP
  X --> QP
  M --> QF["files<br/>@UploadedFiles() · this.files"]
  M --> QP
  B --> RAW["body : chaîne (text/*)<br/>ou octets Uint8Array (le reste)"]
```

Trois idées portent tout le reste :

1. **Le `Content-Type` décide, pas la méthode.** `parseRequest()` (`context/http/Request.ts#HttpRequest.parseRequest`)
   aiguille vers `ParserJson` / `ParserQs` / `ParserXml` / **busboy** / `ParserRaw` selon l'en-tête.
   Ce dernier livre un corps qu'il ne décode pas **tel qu'il est reçu** : une chaîne pour `text/*`
   (au `charset` déclaré), des **octets** (`Uint8Array`, sans copie) pour tout autre type et pour un
   corps sans `Content-Type` (RFC 9110 §8.3 → `application/octet-stream`) — jamais un `{}` qui
   mentirait. Un corps vide laisse `body` inchangé (`context/http/parser.ts#ParserRaw`).
2. **Seul le multipart écrit sur disque.** Les fichiers sont **streamés** au fil de l'eau vers un
   fichier temporaire (`parseMultipart()`, `context/http/Request.ts#HttpRequest.parseMultipart`) — jamais bufferisés en RAM.
   JSON / urlencoded / XML restent en mémoire (petits corps).
3. **Deux budgets distincts, jamais confondus.** Le corps **non-multipart** est borné par `maxBodySize`
   (défaut **1 MiB**) ; le multipart a **ses propres** limites busboy (`maxFileSize`, `maxTotalFileSize`,
   défaut **500 MB**). Régler l'un ne change rien à l'autre — c'est le piège n° 1.

## 📖 Lexique

| Terme                       | Sens                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Corps (body)                | Les octets envoyés **après** les en-têtes d'une requête (le contenu d'un `POST`).                                  |
| `Content-Type`              | En-tête déclarant le format du corps (`application/json`, `multipart/form-data`…). Il décide du parser.            |
| `multipart/form-data`       | Format d'un formulaire qui contient des **fichiers** : le corps est découpé en _parts_ séparées (RFC 7578).        |
| Boundary                    | Chaîne-séparateur (`--…`) qui délimite chaque _part_ d'un corps multipart.                                         |
| Part                        | Un bloc d'un corps multipart : soit un **champ texte** (`field`), soit un **fichier** (`file`).                    |
| Field / File                | Champ texte (→ `body`) vs fichier uploadé (→ `files`), les deux issus du même corps multipart.                     |
| busboy                      | La bibliothèque de parsing multipart **en flux** (`@fastify/busboy`) : elle lit le corps sans le charger en RAM.   |
| Streaming (au fil de l'eau) | Écrire le fichier sur disque **pendant** sa réception, octet par octet — au lieu d'attendre le corps entier.       |
| Fichier temporaire (temp)   | Le fichier écrit par busboy dans `uploadDir`, nommé par un UUID. Le contrôleur le déplace ou le laisse expirer.    |
| `urlencoded`                | `application/x-www-form-urlencoded` : un formulaire simple `a=1&b=2` (pas de fichier).                             |
| Payload                     | Synonyme de corps de requête, surtout quand on parle de sa **taille**.                                             |
| 413 « Content Too Large »   | Le statut HTTP renvoyé quand le corps dépasse une borne (RFC 9110 §15.5.14).                                       |
| `Content-Length`            | En-tête annonçant la taille du corps. Sert au pré-contrôle 413 **avant** de lire.                                  |
| Chunked                     | Corps envoyé sans `Content-Length` (`Transfer-Encoding: chunked`) : la taille n'est connue qu'en cours de lecture. |
| Path traversal              | Attaque où un nom de fichier (`../../etc/passwd`) fait écrire **hors** du dossier prévu.                           |
| Hash d'intégrité            | Empreinte (`sha256`…) calculée pendant le stream, pour vérifier qu'un fichier n'a pas été altéré.                  |
| `Readable`                  | Un flux Node lisible. `@Body({ stream: true })` en injecte un — le corps brut, non parsé.                          |

## Qu'est-ce qu'un upload, ici ?

Imagine un **guichet de dépôt**. Le client arrive avec une enveloppe (`Content-Type`) : dedans, soit un
formulaire à plat (JSON, urlencodé, XML) que le guichetier **recopie sur une fiche** en mémoire, soit un
**colis** (multipart) qu'il pose **directement dans une consigne** (le disque) sans jamais le tenir à
bout de bras. Dans les deux cas, ton contrôleur ne voit pas l'enveloppe : il reçoit la fiche
(`body`) et le bordereau de consigne (`files`).

Concrètement, la couche a quatre responsabilités, et rien d'autre :

1. **Choisir le parser** d'après le `Content-Type`.
2. **Décoder les champs** (JSON, urlencoded, XML) → `body`, lus par `@Body()`.
3. **Streamer les fichiers** multipart vers le disque, sans pic RAM → `files`, lus par
   `@UploadedFiles()`.
4. **Borner la taille** — rejeter en `413` un corps qui menace la mémoire ou le disque.

Le routage, le firewall, le contrôleur viennent après : ils reçoivent un corps déjà parsé et déjà borné.

## La vision Nodefony

Trois choix structurent l'implémentation, et chacun a une raison de sécurité ou de performance.

**Le multipart ne touche jamais la RAM.** Là où l'ancien chemin bufferisait le corps entier, busboy lit
le flux et écrit chaque fichier au fil de l'eau dans le dossier temporaire (`streamMultipart()`,
`context/http/Request.ts#HttpRequest.streamMultipart`). Un upload de 1 Go ne coûte donc pas 1 Go de heap — seuls les petits
champs texte restent en mémoire. C'est ce qui rend un endpoint d'upload public tenable.

**Le nom du fichier temporaire n'est jamais celui du client.** Chaque fichier reçu est écrit sous un nom
`randomUUID()` + extension d'origine (`context/http/Request.ts#HttpRequest.streamMultipart`) : un nom malveillant
(`../../etc/passwd`) ne peut pas influencer le **chemin** d'écriture. Le nom d'origine est conservé en
**métadonnée** (`filename`), pas dans le chemin.

**Deux budgets, secure-by-default.** Le corps non-multipart est plafonné à **1 MiB** par défaut
(`maxBodySize`, `http/nodefony/config/config.ts#httpConfigSchema`) — un `POST` JSON géant est rejeté avant d'être bufferisé. Le
multipart, lui, a ses propres bornes busboy (par fichier, cumul, nombre) qui coupent le flux et
nettoient les temporaires déjà posés au moindre dépassement (`context/http/Request.ts#HttpRequest.enforceBodyLimit`).

> [!IMPORTANT]
> `@nodefony/http` ne peut pas importer `@nodefony/framework` (cycle). Les **décorateurs**
> (`@Body`, `@UploadedFiles`…) vivent donc dans `@nodefony/framework`, mais ils lisent les emplacements
> (`body`, `files`) remplis par `@nodefony/http`. Une page, deux modules — c'est le prix du
> découplage.

## 🚀 Démarrage rapide

Dans une application générée par `nodefony create app`, le parsing du corps est **déjà branché** : tu
n'écris que tes bornes (si les défauts ne conviennent pas) et le contrôleur qui reçoit l'upload.

### 1. Les bornes de payload

Réglées sur le module `@nodefony/http`, dans son fragment `nodefony/config/http.ts` (que le manifeste
passe à `use()`). Toutes ces clés sont facultatives : ce sont les défauts du schéma, écrits ici pour
les rendre visibles et les resserrer.

```typescript
// nodefony/config/http.ts — bornes de payload de l'application
import type { IHttpConfigInput } from "@nodefony/http";

export const httpConfig = () =>
  ({
    // Corps NON-multipart (JSON, urlencoded, XML, brut) : 1 MiB par défaut.
    // Au-delà → 413 « Content Too Large ». 0 = illimité.
    maxBodySize: 1_048_576,
    upload: {
      // Chaque fichier (busboy limits.fileSize) — dépassement → 413.
      maxFileSize: 10 * 1024 * 1024, // 10 MiB
      // Cumul de TOUS les fichiers d'une même requête (compteur Nodefony).
      maxTotalFileSize: 30 * 1024 * 1024, // 30 MiB
      maxFiles: 10, // nombre de fichiers — anti-DoS
      // Intégrité optionnelle : hash calculé PENDANT le stream (0 relecture).
      hashAlgorithm: "sha256",
    },
  }) satisfies IHttpConfigInput;
```

### 2. Le contrôleur qui reçoit l'upload

Le pipeline a déjà streamé les fichiers sur disque et parsé les champs texte. Le contrôleur les lit par
paramètres décorés — `@UploadedFiles()` pour les fichiers, `@Body("champ")` pour un champ — puis déplace
chaque fichier vers son emplacement définitif.

```typescript
// nodefony/controller/UploadController.ts — reçoit un upload multipart
import {
  Controller,
  controller,
  Post,
  Body,
  UploadedFiles,
} from "@nodefony/framework";
import type { ContextType, IUploadedFile } from "@nodefony/http";
import path from "node:path";

@controller("/avatars")
class UploadController extends Controller {
  constructor(context: ContextType) {
    super("UploadController", context);
  }

  // multipart/form-data : les fichiers arrivent DÉJÀ écrits en temp (streaming
  // busboy), les champs texte via @Body(). @UploadedFile() donnerait le premier.
  @Post("/")
  async upload(
    @UploadedFiles() files: IUploadedFile[] | undefined,
    @Body("label") label: string | undefined,
  ) {
    const saved: Array<{ name: string; size: number }> = [];
    for (const file of files ?? []) {
      // SÉCURITÉ : le temp est nommé par un UUID (jamais le nom client). Pour la
      // DESTINATION, on impose NOTRE nom — jamais file.filename brut (traversal).
      const safeName = `${Date.now()}-${path.basename(file.filename)}`;
      const dest = path.resolve("/var/app/uploads", safeName);
      await file.moveAsync(dest); // variante non bloquante (recommandée)
      saved.push({ name: file.filename, size: file.size });
    }
    return this.renderJson({ label: label ?? null, files: saved });
  }
}

export default UploadController;
```

### 3. Vérifier depuis le terminal

```bash
# multipart : un champ texte + un fichier, sur le port TLS
curl -k -F "label=profil" -F "file=@./photo.png" https://127.0.0.1:5152/avatars/
# {"label":"profil","files":[{"name":"photo.png","size":12345}]}

# corps JSON non-multipart > maxBodySize (1 MiB) → rejet avant lecture
curl -k -X POST -H "content-type: application/json" \
     --data-binary @big.json https://127.0.0.1:5152/avatars/
# HTTP/2 413  (Request body too large)
```

## 🏗️ Architecture interne — le trajet d'un corps multipart

Une requête multipart traverse `HttpRequest` → busboy → disque → `UploadService`, puis atterrit dans le
contrôleur avec `files`/`body` déjà remplis.

```mermaid
sequenceDiagram
  participant C as Client
  participant R as HttpRequest
  participant B as busboy
  participant D as disque (temp)
  participant U as UploadService
  participant Ctrl as Controller
  C->>R: POST multipart/form-data
  R->>R: parseRequest() — content-type = multipart
  R->>B: request.pipe(busboy)
  B->>D: chaque fichier → <uuid>.<ext> (au fil de l'eau)
  B-->>R: field (texte) → body
  Note over B,D: limites fileSize / total / files → 413 + cleanup des temp
  B->>R: finish
  R->>U: createUploadFile() → UploadedFile (stat async)
  R->>Ctrl: onRequestEnd — files / body prêts
  Ctrl->>D: file.moveAsync(dest)
```

Les points d'implémentation qui expliquent des comportements surprenants :

1. **L'aiguillage lit le `Content-Type`, pas la méthode** — `parseRequest()`
   (`context/http/Request.ts#HttpRequest.parseRequest`). `PATCH` porte un corps comme `POST`/`PUT` : il figure dans la table
   des méthodes parsées (`context/http/Request.ts#parse`) — l'oubli laissait tout `PATCH` avec un corps vide.
2. **Le multipart draine sur un `finish`, après flush de tous les writes** — `streamMultipart()`
   (`context/http/Request.ts#HttpRequest.streamMultipart`) accumule les `Promise` d'écriture disque et ne résout `{ fields, files }`
   qu'une fois tous les fichiers fermés (`bb.on("finish")`, `context/http/Request.ts#HttpRequest.streamMultipart`).
3. **Une limite dépassée nettoie les temporaires déjà posés** — `abort()`
   (`context/http/Request.ts#HttpRequest.streamMultipart`) délie le flux, détruit les write-streams ouverts et `unlink` les temp
   déjà écrits (`context/http/Request.ts#unlinkQuiet`) avant de rejeter en `413` : pas d'orphelins sur le disque.
4. **Les autres formats drainent AVANT de concaténer** — la base `Parser.parse()` attend `end`
   (`context/http/parser.ts#Parser.parse`) avant `Buffer.concat` : sans ce drain, `ParserQs`/`ParserXml`
   lisaient un corps partiel → `body` vide (bug de régression, cf tests).
5. **Un multipart sans boundary exploitable ne crashe pas** — `new Busboy()` lève **synchroniquement** ;
   c'est rattrapé et on bascule sur le `Parser` brut (`context/http/Request.ts#HttpRequest.parser`).

## ⚙️ Configuration — deux budgets, jamais confondus

C'est la distinction la plus utile de cette page. **Le multipart n'écoute pas `maxBodySize`** ; le
non-multipart n'écoute pas `upload.*`.

### Corps non-multipart — `maxBodySize`

| Option        | Type   | Défaut              | Effet                                                                          |
| ------------- | ------ | ------------------- | ------------------------------------------------------------------------------ |
| `maxBodySize` | octets | `1_048_576` (1 MiB) | Plafond d'un corps **JSON / urlencoded / XML / brut** → `413`. `0` = illimité. |

Deux rideaux, tous deux `runtimeMutable` (éditable à chaud) : un **pré-check** sur `Content-Length`
qui rejette **avant** de lire (`enforceBodyLimit()`, `context/http/Request.ts#HttpRequest.enforceBodyLimit`), puis un **compteur
en streaming** qui coupe le socket si le corps déborde sans `Content-Length` honnête — chunked ou
menteur (`Parser.write()`, `context/http/parser.ts#Parser.write`, dépassement `context/http/parser.ts#Parser.write`).
Champ `maxBodySize` du schéma : `config/config.ts#httpConfigSchema`.

**Par requête** : `maxBodySize` et les limites `upload.*` (hors `uploadDir`) sont sur la liste blanche
du calque de configuration — une application peut les changer pour une requête
(`overlayConfig("@nodefony/http", { maxBodySize: … })`, posé dans un écouteur `onRequestScope`). Ils
sont lus au moment de lire le corps (`Request.readBodyLimits()`), donc un calque posé après ce moment
(au pare-feu, dans un contrôleur) n'agit pas. Détail : [configuration](../../../../../docs/guides/configuration.md).

### Par route — l'option `upload`

Une route règle ses propres bornes d'envoi, sans toucher à celles des autres : un dépôt de vidéos
relève `maxFileSize`, un avatar l'abaisse. Chaque clé déclarée remplace celle de la configuration,
**dans les deux sens** ; une clé absente garde la valeur de la configuration
(`framework/nodefony/src/Route.ts#RouteOptions.upload`).

```ts ignore
// un avatar : 256 Kio au plus, un seul fichier, son empreinte calculée pendant le flux
@Post("/avatar", { upload: { maxFileSize: 262_144, maxFiles: 1, hashAlgorithm: "sha256" } })
async avatar(@UploadedFile() file: IUploadedFile | undefined) {
  return { size: file?.size ?? 0, sha256: file?.hash ?? null };
}
```

- **Le fichier trop gros est coupé PENDANT son flux** (413) : la route est résolue avant la lecture
  du corps, ses bornes s'appliquent donc à busboy comme celles de la configuration — jamais un
  fichier écrit en entier puis refusé (`context/http/Request.ts#HttpRequest.readBodyLimits`).
- **Une route sans l'option ne paie rien** : aucune fusion, aucune allocation.
- **Validée à la déclaration** (`framework/nodefony/decorators/routerDecorators.ts#checkedUpload`) :
  entiers ≥ 1, empreinte connue, aucune clé inconnue — une faute de frappe (`maxFilesize`) laisserait
  sinon la route sur la borne de l'application. `uploadDir` et `encoding` restent ceux de la
  configuration. Exclue avec `bodyStream: true`, dont le corps n'est jamais lu par le pipeline — un
  flux se borne par l'option `maxBodySize` (§ « Gros upload sans pic mémoire »).

### Par route — l'option `maxBodySize`

Pour un corps **lu par le pipeline** (JSON, urlencoded, XML, brut), l'option de route `maxBodySize`
remplace celle de la configuration, dans les deux sens : `@Post("/import", { maxBodySize: 50 *
1024 ** 2 })` relève le plafond d'une seule route d'import sans relâcher les autres. Entier ≥ 0,
`0` = illimitée, validé à la déclaration (`framework/nodefony/decorators/routerDecorators.ts#checkedMaxBodySize`).
Pour un corps **en flux**, c'est la seule borne qui s'applique (§ « Gros upload sans pic mémoire »).

### Fichiers multipart — `upload.*`

Table dérivée de `uploadSchema` (`config/config.ts#uploadSchema`). Toutes les bornes sont `runtimeMutable`.

| Option             | Type                             | Défaut                 | Effet                                                                                                        |
| ------------------ | -------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| `uploadDir`        | chemin                           | `""` → `kernel.tmpDir` | Dossier de dépôt des temporaires. Vide = temp du kernel (`config/config.ts#uploadSchema`).                   |
| `maxFileSize`      | octets                           | `524_288_000` (500 MB) | Taille max d'**UN** fichier (busboy `limits.fileSize`) → `413` (`config/config.ts#uploadSchema`).            |
| `maxTotalFileSize` | octets                           | `524_288_000` (500 MB) | Taille **CUMULÉE** des fichiers d'une requête (compteur Nodefony) → `413` (`config/config.ts#uploadSchema`). |
| `maxFiles`         | entier                           | `1000`                 | Nombre max de fichiers (busboy `limits.files`) → `413` (`config/config.ts#uploadSchema`).                    |
| `maxFields`        | entier                           | `1000`                 | Nombre max de champs texte (busboy `limits.fields`) → `413` (`config/config.ts#uploadSchema`).               |
| `maxFieldsSize`    | octets                           | `2_097_152` (2 MB)     | Taille max d'un champ texte (busboy `limits.fieldSize`) (`config/config.ts#uploadSchema`).                   |
| `hashAlgorithm`    | `false` \| `sha256`/`sha1`/`md5` | `false`                | Hash calculé pendant le stream (intégrité) (`config/config.ts#uploadSchema`).                                |
| `encoding`         | chaîne                           | `"utf-8"`              | Encodage par défaut des champs texte (busboy `defCharset`) (`config/config.ts#uploadSchema`).                |

> [!WARNING]
> `uploadDir` vide est **résolu au boot** sur le répertoire temporaire du kernel par le builder de config
> (`defineModuleConfig.ts#applyKernelDefaults`) : un défaut vide n'est jamais un chemin vide en runtime. Ne dérérérence
> **jamais** le kernel au top-level d'un `config.ts` — c'est la raison du champ marqué `kernelDerived`.

## 🧰 API — accéder aux champs et aux fichiers

Depuis un contrôleur, deux surfaces équivalentes : les **décorateurs de paramètre** (déclaratif,
recommandé) et les **getters** de `Controller` (impératif). Les signatures exactes vivent dans
`.ai/symbols.json` — jamais recopiées ici.

| Accès                                              | Source lue                        | Ancrage                                                                      |
| -------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------- |
| `@UploadedFiles() f: IUploadedFile[]`              | tous les fichiers (`files`)       | `resolveParamArg` `"files"` (`routerDecorators.ts#UploadedFiles`)            |
| `@UploadedFile() f: IUploadedFile`                 | le **premier** fichier            | `resolveParamArg` `"file"` (`routerDecorators.ts#UploadedFile`)              |
| `@Body() body`                                     | tous les champs parsés (`body`)   | `resolveParamArg` `"body"` (`routerDecorators.ts#Body`)                      |
| `@Body("label") v`                                 | un seul champ du body             | même source, clé (`routerDecorators.ts#Body`)                                |
| `@Body({ stream: true }) s: NodeJS.ReadableStream` | le **flux brut**, parse **sauté** | `resolveParamArg` stream (`routerDecorators.ts#resolveParamArg`)             |
| `this.files`                                       | équivalent getter des fichiers    | `Controller.files` (`framework/nodefony/src/Controller.ts#Controller.files`) |
| `this.body`                                        | équivalent getter des champs      | `Controller.body` (`framework/nodefony/src/Controller.ts#Controller.body`)   |

Les décorateurs `@UploadedFile` / `@UploadedFiles` sont des fabriques de paramètre
(`routerDecorators.ts#UploadedFiles`), exportées par `@nodefony/framework` ; leurs interfaces `IUploadedFile` /
`IParsedUploadFile` viennent de `@nodefony/http` (`interfaces/IUpload.ts#IUploadedFile`, `interfaces/IUpload.ts#IParsedUploadFile`).

### Un fichier uploadé — `UploadedFile`

Chaque entrée de `files` est un `UploadedFile` (`service/upload/upload-service.ts#UploadedFile`), déjà écrit
sur disque. Ses membres utiles :

| Membre                   | Ce qu'il donne                                                                                                                                                              | Ancrage                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `filename`               | Nom **d'origine** déclaré par le client (métadonnée, jamais le chemin).                                                                                                     | `realName()` (`service/upload/upload-service.ts#UploadedFile.realName`)           |
| `size`                   | Taille réellement écrite (octets).                                                                                                                                          | `getSize()` (`service/upload/upload-service.ts#UploadedFile.getSize`)             |
| `prettySize`             | Taille lisible (`« 1.2 MB »`).                                                                                                                                              | `getPrettySize()` (`service/upload/upload-service.ts#UploadedFile.getPrettySize`) |
| `mimeType`               | Type MIME déclaré (`image/png`…), sinon deviné de l'extension ; `false` si ni l'un ni l'autre. Déclaratif : jamais une preuve du contenu.                                   | `getMimeType()` (`service/upload/upload-service.ts#UploadedFile.getMimeType`)     |
| `hash` / `hashAlgorithm` | Empreinte d'intégrité si `upload.hashAlgorithm` est réglé.                                                                                                                  | `interfaces/IUpload.ts#IUploadedFile.hashAlgorithm`                               |
| `moveAsync(target)`      | Déplace le temp — **non bloquant, recommandé** dans le pipeline. Rend le `FileClass` de la destination (sans nom d'origine ni empreinte : ils restent sur le fichier reçu). | `moveAsync()` (`service/upload/upload-service.ts#UploadedFile.moveAsync`)         |
| `move(target)`           | Variante **synchrone** (compat) — bloque l'event-loop.                                                                                                                      | `move()` (`service/upload/upload-service.ts#UploadedFile.move`)                   |

`move`/`moveAsync` acceptent un **fichier cible** ou un **dossier existant** : sur un dossier, la
destination est bâtie avec `filename` — d'où l'avertissement de sécurité ci-dessous.

### Gros upload sans pic mémoire — `@Body({ stream: true })`

Pour piper directement un très gros corps (vidéo, backup) vers le disque ou S3 sans passer par busboy ni
par la RAM, `@Body({ stream: true })` court-circuite le parse et injecte l'`IncomingMessage` brut (un
`Readable`). Le pipeline sait le sauter en amont via `routeExpectsBodyStream()`
(`routerDecorators.ts#routeExpectsBodyStream`), mémoïsé sur la route.

Une route **à schéma** écrit la même chose `bodyStream: true` et lit le flux dans `input.body`
([décorateurs](../../framework/docs/decorateurs.md)) : un seul mécanisme, deux écritures.

```ts
// fragment — le contrôleur pipe le flux lui-même (0 parse, 0 pic RAM)
@Post("/backup", { maxBodySize: 10 * 1024 ** 3 }) // 10 Gio au plus
async backup(@Body({ stream: true }) body: NodeJS.ReadableStream) {
  await pipeline(body, createWriteStream("/var/app/backup.tar")); // node:stream/promises
  return this.renderJson({ ok: true });
}
```

**La borne d'un flux se déclare sur la route** : `maxBodySize` de la configuration (1 MiB) ne s'y
applique pas — une route d'envoi volumineux n'hérite pas du plafond des corps lus. Avec l'option de
route `maxBodySize` (`framework/nodefony/src/Route.ts#RouteOptions.maxBodySize`) :

- `Content-Length` au-delà de la borne → **413 avant l'action**, sans lire un octet
  (`context/http/Request.ts#HttpRequest.limitStreamedBody`) ;
- aucune longueur annoncée (`chunked`, HTTP/2) → le flux remis à l'action est enveloppé et **coupé
  en 413 pendant le flux** dès qu'il dépasse (`context/http/bodyLimit.ts#BodyLimitStream`) : la
  lecture de l'action rejette, le pipeline rend l'erreur ;
- route sans l'option : aucune borne, aucune enveloppe — le flux brut, comme avant.

**Corps que l'action ne lit pas, ou abandonne en route.** Elle peut répondre sans le lire (refus
métier, doublon déjà reçu) : le pipeline règle alors le corps resté sur le fil comme celui d'un
refus (RFC 9112 §9.6, `context/http/Response.ts#HttpResponse.settleUnreadStreamBody`) — en HTTP/1.1,
un corps annoncé d'au plus 256 Kio est vidé et la connexion réutilisée ; au-delà, ou de longueur
inconnue, la réponse part avec `connection: close` et le serveur ferme sans lire le reste. En
HTTP/2, `node:http2` ferme lui-même le flux (`RST_STREAM NO_ERROR`) dès la réponse finie. Aucun code
à écrire dans l'action : ni drainage à la main, ni 411 à exiger.

## 🔐 Sécurité

L'upload est une surface d'attaque classique : nom de fichier hostile, saturation disque/RAM, contenu
piégé. Les défenses en place, et **ce qui reste à ta charge**.

<!-- prettier-ignore -->
| Menace | Défense côté framework | À ta charge |
| --- | --- | --- |
| **Path traversal** (chemin d'écriture) | Le temp est nommé `randomUUID()` + extension — jamais le nom client (`context/http/Request.ts#HttpRequest.streamMultipart`). | La **destination** de `move()` (voir avertissement). |
| **Saturation RAM** | Multipart streamé (jamais bufferisé) ; corps non-multipart borné (`maxBodySize`). | Resserrer `maxBodySize` selon l'endpoint. |
| **Saturation disque** | `maxFileSize` + `maxTotalFileSize` + `maxFiles` ; `abort()` nettoie les temp à l'abandon (`context/http/Request.ts#HttpRequest.streamMultipart`). | Purger les temp non déplacés (TTL / cron). |
| **DoS par quantité** | `maxFields` / `maxFiles` / `parts` → `413` (`context/http/Request.ts#HttpRequest.streamMultipart`). | — |
| **Type de fichier hostile** | `mimeType` **déclaré** est exposé tel quel. | Valider le type/contenu réel (le MIME client est déclaratif). |

> [!WARNING]
> **Path traversal sur la destination.** `move(dir)` / `moveAsync(dir)` vers un **dossier** construit le
> chemin final avec `file.filename` — le nom **client** (`service/upload/upload-service.ts#UploadedFile.filename`). Un nom
> `../../etc/cron.d/x` s'échapperait du dossier. Le framework protège le chemin du **temporaire**, pas
> celui que **tu** choisis. Règle : passe une **cible complète** que tu contrôles, ou assainis toujours
> avec `path.basename(file.filename)` — exactement le `safeName` du Démarrage rapide.

## ⚡ Performance & mémoire

Le parsing du corps est sur le chemin de chaque requête écrivante — les choix visibles dans le code :

- **Multipart en flux pur** — plus de double-bufferisation : busboy écrit sur disque au fil de l'eau,
  seuls les champs texte restent en mémoire (`context/http/Request.ts#HttpRequest.initialize`).
- **Rejet AVANT lecture** — le pré-check `Content-Length` renvoie `413` sans lire un octet
  (`context/http/Request.ts#HttpRequest.readBodyLimits`) ; le compteur streaming **libère immédiatement** la RAM déjà
  bufferisée au dépassement (`context/http/parser.ts#Parser.write`).
- **`stat` non bloquant** — `UploadedFile.create()` résout les stats du fichier en async
  (`service/upload/upload-service.ts#UploadedFile.create`), plus de `lstatSync` par fichier uploadé.
- **Listeners jumeaux nettoyés** — le drain de fin de corps retire ses écouteurs `end`/`error`/overflow
  à la main (`once` n'auto-détache que celui qui fire) (`context/http/parser.ts#Parser.ended`).
- **Hash opt-in** — `hashAlgorithm: false` par défaut : zéro coût CPU tant que l'intégrité n'est pas
  demandée.

Rejouer une charge d'upload : skill `nodefony-load-test`. Gate mémoire avant tout commit touchant le
pipeline : `npm run test:memory` (skill `nodefony-check-memory-health`).

## 📜 Normes appliquées

| Domaine                            | Norme                            | Ancrage                                                                                     |
| ---------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------- |
| Formulaire avec fichiers           | RFC 7578 (`multipart/form-data`) | `parseMultipart()` via busboy (`context/http/Request.ts#HttpRequest.parseMultipart`)        |
| Corps trop gros → 413              | RFC 9110 §15.5.14                | `enforceBodyLimit()` (`context/http/Request.ts#HttpRequest.enforceBodyLimit`)               |
| 413 en streaming (chunked/menteur) | RFC 9110 §15.5.14                | `Parser.write()` (`context/http/parser.ts#Parser.write`)                                    |
| 413 d'un corps en flux (route)     | RFC 9110 §15.5.14                | `BodyLimitStream` (`context/http/bodyLimit.ts#BodyLimitStream`)                             |
| Corps non lu : fermer, pas lire    | RFC 9112 §9.6                    | `settleUnreadStreamBody()` (`context/http/Response.ts#HttpResponse.settleUnreadStreamBody`) |
| Bornes multipart → 413             | RFC 9110 §15.5.14                | `stream.on("limit")` (`context/http/Request.ts#HttpRequest.enforceBodyLimit`)               |
| Défense path traversal (nom temp)  | OWASP — File Upload              | `randomUUID()` (`context/http/Request.ts#HttpRequest.streamMultipart`)                      |
| Charset du corps honoré            | RFC 9110 (Content-Type)          | `getCharset()` (`context/http/Request.ts#HttpRequest.getCharset`)                           |

## ⚠️ Pièges

| Symptôme                                                | Cause                                                                             | Correction                                                                                                                  |
| ------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `@Body()` est vide sur un upload de fichier             | Les fichiers vont dans `files`, **pas** dans `body`                               | Lire les fichiers avec `@UploadedFiles()` / `this.files` ; `@Body()` = champs texte                                         |
| Un `POST` JSON de 1,5 Mo est refusé en `413`            | `maxBodySize` vaut **1 MiB** par défaut                                           | Augmenter `maxBodySize` (pas `upload.maxFileSize`)                                                                          |
| Un gros fichier passe alors que `maxBodySize` est petit | Le multipart **n'écoute pas** `maxBodySize`                                       | Régler `upload.maxFileSize` / `maxTotalFileSize`                                                                            |
| Un avatar de 2 Go remplit le disque avant d'être refusé | La borne de l'application (500 Mo) vaut pour toutes les routes                    | Option de route `upload: { maxFileSize }` — coupé pendant le flux                                                           |
| `413` sur upload sans message clair                     | Une borne busboy atteinte en streaming (fichier, cumul, nombre)                   | Vérifier les bornes `upload.*` — 413 émis sur `stream.on("limit")` (`context/http/Request.ts#HttpRequest.enforceBodyLimit`) |
| Un fichier écrit `../../etc/…` après un `move`          | `move(dossier)` utilise le nom **client** (`upload-service.ts#UploadedFile.move`) | Passer une cible complète, ou `path.basename(file.filename)`                                                                |
| Des fichiers temporaires s'accumulent dans `uploadDir`  | Le contrôleur ne déplace jamais le temp                                           | Appeler `moveAsync()` (ou purger l'ancien temp par TTL)                                                                     |
| `body` vide sur `PATCH`                                 | Déjà géré : `PATCH` est dans la table des méthodes parsées                        | Aucune — corps `PATCH` parsé comme `POST` (`context/http/Request.ts#parse`)                                                 |
| Corps `latin1` mal décodé                               | Déjà géré : le `charset=` du `Content-Type` est honoré                            | Aucune — `getCharset()` normalise (`context/http/Request.ts#HttpRequest.getCharset`)                                        |
| `multipart` sans boundary fait planter                  | `new Busboy()` throw synchrone                                                    | Déjà géré : bascule sur le parser brut (`context/http/Request.ts#HttpRequest.parseRequest`)                                 |

## 🧪 Tests & couverture

Les chiffres exacts vivent dans la carte de tests de cette page (régénérée depuis vitest, jamais figés
dans le Markdown).

| Type                        | Où                                                                                                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unitaires — `UploadedFile`  | `unit/UploadedFile.test.ts` — `create()` async, `move`/`moveAsync`, `mimeType`, `realName`                                                                                                                    |
| Unitaires — `@Body` stream  | `framework` `unit/BodyStream.test.ts` — `@Body({ stream })`, `resolveParamArg`, `routeExpectsBodyStream`                                                                                                      |
| Intégration — multipart     | `http/upload.test.ts` — upload simple, multi-fichiers, mime non-octet, champ + fichier, `413` par fichier et cumulé ; bornes et empreinte PAR ROUTE (abaissée, relevée), aucun temporaire laissé par un refus |
| Unitaires — option `upload` | `framework` `unit/httpMethodDecorators.test.ts` — portée jusqu'à la route, figée ; refus à la déclaration                                                                                                     |
| Intégration — content-types | `http/body-content-types.test.ts` — JSON, urlencoded, `@Body("champ")`, XML → `body`                                                                                                                          |
| Intégration — bornes        | `http/body-limit.test.ts` — sous la limite `200`, `Content-Length` > 1 MiB → `413`, chunked > 1 MiB refusé                                                                                                    |
| Intégration — flux brut     | `integration/bodyStream.test.ts` — `@Body({ stream })` bout-en-bout (TLS + clair), non-régression `@Body()`                                                                                                   |
| Intégration — flux borné    | `integration/bodyStreamBounds.test.ts` — `maxBodySize` de route (413 avant l'action, 413 en cours de flux, corps lu), corps non lu (HTTP/1.1, h2c)                                                            |
| Unitaire — enveloppe        | `unit/bodyLimit.test.ts` — `BodyLimitStream` : borne, détachement, source intacte tant que l'action ne lit pas                                                                                                |

Ce qui **manque** aujourd'hui : pas de banc de **charge** dédié à l'upload (le streaming multipart n'est
exercé que fonctionnellement), pas de test **d'attaque** (`*.attack.test.ts`) sur le path traversal de
`move()` dans un dossier, et les bornes `maxFiles` / `maxFields` / `maxFieldsSize` ne sont pas couvertes
individuellement (seules `maxFileSize` et `maxTotalFileSize` le sont).

Suites : `npm test` (unitaires), `npm run test:integration` (serveur requis). Couverture :
`npm run coverage` dans `@nodefony/http` — le pourcentage vit dans le rapport vitest, jamais figé ici.
Skills associés : `nodefony-load-test`, `nodefony-check-memory-health`, `nodefony-security-review`.

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [@nodefony/http — vue du module](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Serveurs](servers.md) · [Sessions](session.md)
- Bornes de payload globales et transport → [Serveurs § Bornes de payload](servers.md#bornes-de-payload)
- Le pipeline qui reçoit ce corps parsé → [pipeline-requete](../../../../../docs/architecture/pipeline-requete.md)
- Routage, contrôleurs et décorateurs `@Body`/`@UploadedFiles` → [@nodefony/framework](../../framework/docs/index.md)
- Configuration d'application (`defineConfig`, `use`) → [configuration](../../../../../docs/guides/configuration.md)
