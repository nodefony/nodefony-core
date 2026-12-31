# API — `@nodefony/media/server`

> isomorphe (ECMAScript + Fetch, 0 Node). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

## L'assistant serveur — `@nodefony/media/server` (isomorphe)

ECMAScript et Fetch seuls : aucun module Node, aucun fichier ouvert, aucun processus lancé. Les
octets, l'index des images clés et un éventuel ré-encodage viennent de l'application.

| Exports                                                                                                                                                    | Sert à                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `createHlsAssistant`, `IHlsAssistant`, `IHlsAssistantOptions`, `IHlsReply`, `HlsQuery`, `PaffCapability`                                                   | servir manifeste et segments au contrat du lecteur                                     |
| `openTsVod`, `readTsVodSegment`, `tsVodSegment`, `ITsVod`, `ITsVodSource`, `ITsVodOptions`, `DEFAULT_SEGMENT_MS` (6000), `DEFAULT_FIRST_SEGMENT_MS` (2000) | la VOD seule, sans l'assistant                                                         |
| `fileByteSource`, `fileByteSink`, `IFileHandle`, `IByteSource`, `IByteSink`                                                                                | un `FileHandle` de `node:fs/promises` en source ou en cible d'octets (conteneurs, VOD) |
| `createHlsLiveRelay`, `IHlsLiveRelay`, `IHlsLiveRelayOptions`, `ILiveSource`, `LIVE_ENTRY` (`"index.m3u8"`)                                                | relayer le direct qu'un encodeur écrit                                                 |
| `createTsLive`, `ITsLive`, `ITsLiveOptions`, `ITsLiveNames`, `ITsLiveSound`, `ITsLiveSoundLayout`, `ITsStream`                                             | découper en HLS un direct TS reçu, sans encodeur                                       |
| `createRtpOrder`, `IRtpOrderOptions`                                                                                                                       | remettre dans l'ordre les paquets RTP d'une réception                                  |
| `relayPlaylist`, `liveFieldCoded`, `liveEntrySegment`                                                                                                      | les mêmes gestes, sans le relais                                                       |

`createHlsAssistant(options)` → `IHlsAssistant` :

| Option (`IHlsAssistantOptions`) | Sens                                                                                                                                                                           | Défaut |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| `open(id)`                      | `Promise<ITsVodSource \| null>` ; `null` : inconnu (404). Appelée une fois par identifiant tant qu'il reste parmi les `keep` derniers ; un échec ou un `null` n'est pas retenu | —      |
| `reencode?(id, original)`       | la variante sans trames séparées d'une source PAFF (`Promise<ITsVodSource \| null>`) ; `null` : pas (encore) prête, la copie est servie                                        | —      |
| `keep`                          | relectures gardées ouvertes ; au-delà, la plus ancienne est oubliée                                                                                                            | `4`    |
| `prefetch`                      | lire d'avance le segment suivant pendant que le courant part                                                                                                                   | `true` |
| `onError?(id, error)`           | une source a échoué (réponse `502`, au texte fixe) : l'erreur entière, pour le journal                                                                                         | —      |
| `segmentMs`                     | durée visée d'un segment, en ms                                                                                                                                                | `6000` |
| `firstSegmentMs`                | durée visée du PREMIER segment (borné à `segmentMs`)                                                                                                                           | `2000` |

`ITsVodSource` = `{ bytes, keyframes, packet, close? }` : `bytes` est l'`IByteSource` commun aux
conteneurs (`read(offset, length)`, ci-dessus « Les conteneurs »), de taille **connue** (`size`
nombre : une VOD est un fichier) — `await fileByteSource(handle)` en donne une ; `keyframes` les
`IKeyframe` (`{ ms, offsetBytes }`, croissants, positions alignées sur les paquets) ; `packet` `188`
(TS) ou `192` (M2TS). **`close`** : appelé une fois, quand la relecture n'est plus gardée (`keep`,
`forget`, arrêt) et qu'aucune lecture n'est en cours. Un fichier ouvert dans `open` se ferme LÀ :
sans lui, chaque enregistrement lu laisse un descripteur ouvert.

| Méthode                             | À savoir                                                                                                                                                                                                                                                                           |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `respond(id, file, query?, range?)` | → `Promise<IHlsReply>` = `{ status, headers, body }` (`body` : `Uint8Array` ou chaîne). `file` : `index.m3u8`, ou `{n}.ts` (1 à 6 chiffres). `query` (`HlsQuery`) : `paff`, `v` (`o`/`r`, posé par le manifeste), `entry` (`"1"`), `at` (ms dans le segment) ; le reste est ignoré |
| `handle(request)`                   | → `Promise<Response \| null>` aux normes Fetch : répond si le chemin finit par `/{id}/index.m3u8` ou `/{id}/{n}.ts` (`id` décodé), sinon `null`                                                                                                                                    |
| `forget(id?)`                       | oublie un identifiant et sa variante (enregistrement effacé ou modifié), ou tout                                                                                                                                                                                                   |

- **Le manifeste** recopie `?paff=` sur l'adresse de chaque segment (le HLS natif n'ajoute rien à
  ses requêtes), et y nomme la source choisie : `v=o` (la copie) ou `v=r` (la variante). Un
  segment suit ce nom, pas l'état du moment : une variante devenue prête en cours de lecture ne
  change pas la source d'une lecture commencée, et le cache du navigateur ne confond pas les
  segments des deux (même numéro, autre découpage). `v=r` sans variante → 404. Le dernier
  segment servi est gardé : une pile qui le demande par plages ne le fait pas relire sur la source. Chaque segment part PAT/PMT devant ; un segment demandé avec `entry=1` est
  réparé à l'image clé lisible juste avant `at`.
- **La variante** : source PAFF (`fieldCoded === true`), capacité `none` ou absente, et
  `reencode` fourni → la variante si elle est prête, sinon la copie. `native`, `merged`,
  `software` → la copie.

| Réponse                                                             | Statut, en-têtes                                                                                   |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| manifeste                                                           | `200`, `application/vnd.apple.mpegurl`, `cache-control: no-cache` (la variante peut devenir prête) |
| segment                                                             | `200`, `video/mp2t`, `cache-control: private, max-age=3600`                                        |
| segment d'arrivée (`entry=1`)                                       | `200`, `video/mp2t`, `cache-control: no-store` (il dépend de `at`)                                 |
| fichier, source ou segment inconnu                                  | `404`, JSON `{ error }`                                                                            |
| source illisible (`open` qui lève, ni PAT ni PMT, lecture en échec) | `502`, JSON `{ error }`                                                                            |
| `handle` : identifiant mal encodé (`%` mal formé)                   | `400`, JSON `{ error }`                                                                            |

### Un direct TS découpé en HLS — `createTsLive(options)` → `ITsLive`

Une diffusion reçue (box, clé TNT, IPTV : `references/reception.md`) découpée au fil de l'eau : les
paquets de la vidéo sont copiés tels quels, l'AAC est recousu trame par trame, chaque piste a sa
liste et ses segments. Ni réseau, ni fichier, ni processus : l'application pousse des paquets, et
écrit ce qui sort. Le manifeste principal est à elle (`masterPlaylist`).

| Option (`ITsLiveOptions`)                           | Sens                                                                                                                                                       | Défaut            |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `video`                                             | `ITsLiveNames` = `{ list, segment(n) }` : les noms de ses fichiers                                                                                         | —                 |
| `sounds(streams)`                                   | choisit les pistes de son parmi les `ITsStream` (`{ type, pid, lang? }`) en AAC ADTS du programme → `ITsLiveSound[]` (`{ pid, names }`) ; appelée une fois | —                 |
| `onFile(name, content)`                             | un fichier à écrire : le segment, **puis** la liste qui le nomme — les écrire dans cet ordre                                                               | —                 |
| `onExpired(name)`                                   | un segment sorti de la liste depuis `keep` segments : à effacer                                                                                            | —                 |
| `onEnd(raison)`                                     | `unsupported` (pas de H.264 ni d'AAC ADTS) ou `changed` (d'autres pistes) : plus rien ne sort, en ouvrir un autre ou passer à un encodeur                  | —                 |
| `onLayout?(pid, { sampleRate, channels })`          | la première trame d'une piste ; mono à 24 kHz ou moins : sans doute du HE-AAC v2                                                                           | —                 |
| `onDamage?()`                                       | une image ou du son abîmé à la réception, écarté entier                                                                                                    | —                 |
| `startNumber`                                       | numéro du premier segment ; au-delà de 0, une discontinuité l'annonce (relance)                                                                            | `0`               |
| `firstSegmentMs`, `startSegmentMs`, `startSegments` | un premier segment minuscule, puis des courts : le décodeur se réveille plus tôt                                                                           | `120`, `400`, `4` |
| `segmentMs`                                         | durée visée ensuite, coupée sur une image clé                                                                                                              | `1000`            |
| `soundLeadMs`                                       | son gardé d'avant la première image                                                                                                                        | `500`             |
| `listSize`, `keep`                                  | segments listés ; gardés après leur sortie                                                                                                                 | `10`, `3`         |
| `now`                                               | l'heure du premier échantillon (`EXT-X-PROGRAM-DATE-TIME`)                                                                                                 | `Date.now`        |

`push(ts)` : des paquets de 188 octets entiers, dans l'ordre, **gardés sans copie** jusqu'au segment —
ne pas réutiliser le tampon. Seul le premier programme de la PAT est lu.

`createRtpOrder({ onPayload, onLoss? })` → une fonction à appeler par paquet RTP (RFC 3550) : charge
utile dans l'ordre, doublons ignorés, 32 paquets d'attente avant de déclarer une perte.

### Le relais du direct — `createHlsLiveRelay(options)` → `IHlsLiveRelay`

`ILiveSource` = `{ playlist, read(name) }` : `playlist` est le nom du manifeste d'entrée
(principal, ou une seule liste de médias) ; `read(name)` → `Promise<Uint8Array | null>`, un
fichier de l'encodeur par son nom, sans dossier (`null` : pas, ou plus, là).

| Option (`IHlsLiveRelayOptions`) | Sens                                                                                                                                  | Défaut  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `open(id)`                      | `Promise<ILiveSource \| null>` ; `null` : inconnu (404). Gardée jusqu'à `forget(id)` ; un échec ou un `null` n'est pas retenu         | —       |
| `reencode?(id, original)`       | la variante sans trames séparées d'un direct PAFF (`Promise<ILiveSource \| null>`) ; `null` : pas (encore) prête, la copie est servie | —       |
| `onError?(id, error)`           | une source a échoué (réponse `502`, au texte fixe) : l'erreur entière, pour le journal                                                | —       |
| `readySegments`                 | segments vidéo exigés avant le premier manifeste (chaque langue : 1)                                                                  | `2`     |
| `readyMs`                       | attente au plus du premier manifeste, puis `504`                                                                                      | `20000` |
| `pollMs`                        | relecture des listes pendant l'attente                                                                                                | `250`   |
| `keep`                          | sources gardées (directs et variantes) ; au-delà, la moins demandée est oubliée                                                       | `32`    |

| Méthode                             | À savoir                                                                                                                                                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `respond(id, file, query?, range?)` | `file` : `index.m3u8` (le manifeste d'entrée, quel que soit son nom), une autre liste ou un segment, par son nom (`[\w-][\w.-]*`, types `m3u8`, `ts`, `m4s`, `mp4`, `aac`, `vtt`). `query` : `paff`, `entry` (`"1"`), `at`, `viewer` (64 au plus, `[\w-]` ; sinon ignoré) |
| `handle(request)`                   | → `Promise<Response \| null>` : répond si le chemin finit par `/{id}/{fichier}` (nom valide), sinon `null`                                                                                                                                                                |
| `forget(id?)`                       | oublie un direct et sa variante (encodeur relancé : il renumérote depuis 0), ou tous                                                                                                                                                                                      |

- **Les listes** : chaque URI (segments, listes, `URI="…"`) est réduite à son nom, suivie de
  `?paff=` et `viewer=` si le lecteur les a donnés : l'application sait ainsi qui est encore là. Le relais ne sert rien hors du dossier ; une clé (`#EXT-X-KEY`, URL absolue, `skd://`, `data:`) reste intacte.
- **Une liste absente** d'un direct connu (l'encodeur repart) : `503` et `Retry-After: 1` — hls.js
  abandonne sur un 4xx. Un segment absent : `404`.
- **Un segment de son AAC seul** part toujours d'une trame entière : le premier d'un lancement peut
  s'ouvrir au milieu d'une trame, et hls.js le refuserait.
- **Le premier manifeste** attend que la vidéo ait `readySegments` segments et chaque langue
  un ; les listes et segments suivants répondent sans attendre.
- **La variante** : PAFF lu une fois, sur le premier segment vidéo — TS, ou fMP4 avec l'`init`
  de son `#EXT-X-MAP` (`liveFieldCoded(segment, init?)`) ; capacité `none` ou absente et
  `reencode` fourni → la variante, demandée une fois (redemandée tant qu'elle rend `null`).
- **`merged`** (fMP4 PAFF) : la copie servie réassemblée (`mergePaffSegment`), les 8 derniers
  segments gardés par direct ; le son et l'`init.mp4` passent tels quels.
- **Les dates** (fMP4, images entières) : l'image clé de tête remise à sa place
  (`repairFirstDate`), sur une copie.
- **L'arrivée** (`entry=1&at=<ms>`, segment TS ; `liveEntrySegment(bytes, atMs?)`) : intacte,
  sans copie, si l'on entre par l'IDR de tête ; sinon réparée, sur une copie, à l'image clé que
  le flux signale (`random_access_indicator`, à défaut une IDR) juste avant `at`, la première
  sans `at`. **Une seule** image clé est réparée : le lecteur doit partir d'elle. `createPlayer`
  le fait (`startOnSegmentBoundary` de hls.js, réglable par `hlsConfig`) ; un autre lecteur MSE
  place sa lecture au début du tampon.

| Réponse                               | Statut, en-têtes                                                  |
| ------------------------------------- | ----------------------------------------------------------------- |
| liste                                 | `200`, `application/vnd.apple.mpegurl`, `cache-control: no-cache` |
| segment                               | `200`, son type (`video/mp2t`, `video/iso.segment`…), `no-store`  |
| direct pas prêt au bout de `readyMs`  | `504`, JSON `{ error }`                                           |
| nom refusé, direct ou fichier inconnu | `404`, JSON `{ error }`                                           |
| `open` ou `read` qui lève             | `502`, JSON `{ error }`                                           |

### Plages — `Range` (assistant et relais)

La pile média d'Apple (Safari, iPhone) demande ses segments par plages (`Range: bytes=0-1`
d'abord). `respond(…, range)` et `handle(request)` les honorent : toute réponse d'octets annonce
`accept-ranges: bytes` ; une plage → `206` et `content-range` ; hors du corps → `416`
(`content-range: bytes */taille`) ; plusieurs plages, autre unité ou syntaxe invalide → la
réponse entière (RFC 9110 §14.2). Une liste n'est jamais découpée. Un contrôleur Nodefony passe
`@Headers("range")` à `respond`.

`openTsVod(source, options?)` → `Promise<ITsVod>` = `{ source, segments, psi, videoPid,
fieldCoded }` : lit le début du fichier (PAT/PMT, PID vidéo, PAFF par `hasFieldPictures` —
`fieldCoded` `null` : pas su) et découpe ; lève si ni PAT ni PMT. `readTsVodSegment(vod, n)` →
les octets du segment en paquets de 188 (M2TS converti), sans PAT/PMT ; `tsVodSegment(vod, n, raw,
entry)` ⚠ réécrit `raw` et rend PAT/PMT + paquets, entrée réparée si `entry` (ms) n'est pas
`null`. Les deux lèvent `RangeError` pour un segment inconnu.
