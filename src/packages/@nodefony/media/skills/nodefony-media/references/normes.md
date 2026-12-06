# Normes — ce qui fait foi pour le son et la vidéo du navigateur

> Une affirmation sur un format se vérifie dans sa norme, pas dans un article. Les RFC utiles sont
> **hors ligne** dans `references/rfc/` (texte officiel de l'IETF, redistribuable tel quel) ; les
> normes ISO/IEC ne sont pas libres : seules leurs références sont données. Les specs W3C/WHATWG
> sont vivantes : lire l'amont.
>
> Chaque citation de la RFC 8216 ci-dessous a été relue dans `rfc/rfc8216.txt` (section et texte).
> Les lignes sur les normes ISO/IEC et les specs W3C sont des **renvois**, non vérifiables hors
> ligne : y aller avant d'en faire un argument.

## Hors ligne (`references/rfc/`)

| Fichier                              | Norme                                                     | Statut au relevé                                                                             | Y aller pour                                                                           |
| ------------------------------------ | --------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `rfc8216.txt`                        | HTTP Live Streaming (HLS), 1re édition                    | en vigueur, ni remplacée ni mise à jour                                                      | manifestes, segments, rendus, devoirs du serveur et du client                          |
| `draft-pantos-hls-rfc8216bis-22.txt` | HLS, 2e édition (brouillon)                               | brouillon (révision 22) — un brouillon expire et se remplace : chercher la révision courante | basse latence (`EXT-X-PART`), `EXT-X-SKIP`, ce que la 1re édition ignore               |
| `rfc6381.txt`                        | paramètres `codecs` et `profiles` des types MIME          | en vigueur                                                                                   | écrire `CODECS="avc1.640028,mp4a.40.2"` d'une variante HLS ou d'un `isTypeSupported()` |
| `rfc6464.txt`                        | niveau audio client → mélangeur (extension d'en-tête RTP) | en vigueur                                                                                   | `ssrc-audio-level` : sélection des orateurs côté serveur (SFU)                         |
| `rfc2326.txt`                        | RTSP 1.0                                                  | **remplacée par RFC 7826 (RTSP 2.0)**                                                        | les sources RTSP réelles parlent encore 1.0                                            |

Avant de citer une RFC d'ici, vérifier qu'elle n'a pas été remplacée depuis :
`https://www.rfc-editor.org/rfc/rfc8216.json` (champs `obsoleted_by`, `updated_by`).

### Phrases normatives qui coûtent cher (RFC 8216)

- **§4** — « Each Playlist file MUST be identifiable either by the path component of its URI or by
  HTTP Content-Type » : chemin en `.m3u8` (ou `.m3u`), sinon `application/vnd.apple.mpegurl` ou
  `audio/mpegurl`. → une route sans extension qui répond `text/plain` n'est pas un manifeste.
- **§3.2** — « Each Transport Stream Segment MUST contain a PAT and a PMT, or have an EXT-X-MAP tag
  applied to it. The first two Transport Stream packets in a Segment without an EXT-X-MAP tag
  SHOULD be a PAT and a PMT. » → un segment découpé à la main sans PAT/PMT devant ne se lit pas.
- **§4.3.2.3** — EXT-X-DISCONTINUITY « MUST be present if there is a change in […] file format,
  number, type, and identifiers of tracks, timestamp sequence ». → relancer un encodeur sans
  l'annoncer désynchronise le lecteur.
- **§3.3** — un segment MP4 fragmenté ne se lit pas sans son segment d'initialisation (`ftyp` +
  `moov`), désigné par EXT-X-MAP (§4.3.2.5) ; **§7** : une liste qui porte EXT-X-MAP « MUST indicate
  an EXT-X-VERSION of 6 or higher ».
- **§4.3.3.1** — chaque EXTINF, « when rounded to the nearest integer, MUST be less than or equal
  to the target duration » ; EXT-X-TARGETDURATION est REQUIRED.
- **§4.3.4.1** — `NAME` est REQUIRED ; `LANGUAGE` suit RFC 5646. Un rendu AUDIO « MAY include the
  following characteristic: "public.accessibility.describes-video" » — **le signal normatif de
  l'audiodescription**, là où les diffuseurs se contentent d'un code de langue `qad`.
- **§4.3.4.1.1** — « All EXT-X-MEDIA tags in the same Group MUST have different NAME attributes » ;
  « A Group MUST NOT have more than one member with a DEFAULT attribute of YES. »
- **§4.3.4.2** — BANDWIDTH est REQUIRED sur chaque EXT-X-STREAM-INF, CODECS est SHOULD, et la
  valeur d'AUDIO « MUST match » le GROUP-ID d'un EXT-X-MEDIA de TYPE AUDIO.
- **§4.3.5.1** — EXT-X-INDEPENDENT-SEGMENTS : « all media samples in a Media Segment can be decoded
  without information from other segments ». → l'annoncer sur un flux sans IDR est un mensonge que
  le lecteur paie.
- **§6.2.1** — tout segment listé « MUST be available for immediate download » ; la durée cible
  « MUST NOT change » ; une liste qui contient le dernier segment « MUST contain the EXT-X-ENDLIST
  tag » ; les changements de manifeste « MUST be made atomically » (écrire dans un fichier
  temporaire puis renommer).
- **§6.2.2** — le serveur « MUST NOT remove a Media Segment […] if that would produce a Playlist
  whose duration is less than three times the target duration » ; la valeur
  d'EXT-X-MEDIA-SEQUENCE « MUST NOT decrease or wrap ».
- **§6.3.3** — le client « SHOULD NOT choose a segment that starts less than three target
  durations from the end of the Playlist file ». → un direct de deux segments attend ; ce n'est
  une faute du serveur que s'il RETIRE trop tôt (§6.2.2), pas dans ses premières secondes.

Extraire d'autres phrases normatives sans lire tout le texte : chercher `MUST`, `SHOULD`, `REQUIRED`
dans la section visée.

## Normes ISO/IEC et UIT (références seules)

| Norme                                    | Objet                                                             | Les points qui comptent ici                                                                                                                                              |
| ---------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ISO/IEC 13818-1 (MPEG-2 Systems)         | flux de transport (TS) : paquets de 188 octets, PAT/PMT, PES, PCR | paquet nul : PID `0x1FFF` ; `PES_packet_length` ; champ d'adaptation (bourrage)                                                                                          |
| ISO/IEC 14496-10 / UIT-T H.264           | vidéo AVC                                                         | §7.3 (SPS, PPS, en-tête de tranche) ; IDR (NAL 5) ; `field_pic_flag` (PAFF) ; MMCO (§8.2.5)                                                                              |
| ISO/IEC 14496-12 (ISOBMFF)               | MP4 et MP4 fragmenté : `moov`, `moof`, `trun`, listes d'édition   | une piste par `trak` ; un échantillon par entrée de `trun`                                                                                                               |
| ISO/IEC 14496-15                         | H.264 dans MP4 : `avcC`                                           | taille du préfixe de longueur des NAL ; SPS/PPS dans l'init                                                                                                              |
| ISO/IEC 14496-3                          | audio AAC, en-tête ADTS                                           | HE-AAC (SBR) et HE-AACv2 (PS) : signalisation implicite ou explicite                                                                                                     |
| ISO 639-2                                | codes de langue à trois lettres                                   | `qaa`–`qtz` réservés à l'usage local (VO, audiodescription par convention de diffuseurs) ; HLS attend, lui, une étiquette RFC 5646 (`fr`) : comparer par `canonicalLang` |
| UIT-R BS.1770 / EBU R128 / EBU Tech 3341 | intensité sonore (LUFS), crête vraie, vumètre EBU                 | cible de diffusion −23 LUFS ; momentané 400 ms, court terme 3 s, intégré à portes                                                                                        |

## W3C / WHATWG (vivantes)

| Spec                                 | Ce qu'on y vérifie                                                                                                                                                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Web Audio API (W3C)                  | `AudioContext`, `MediaElementAudioSourceNode` (une par élément ; silence si la source est d'une autre origine sans CORS), `AudioWorklet` (contexte sécurisé), `DynamicsCompressorNode` (gain de rattrapage), `setTargetAtTime` |
| Media Source Extensions (W3C)        | `SourceBuffer`, `isTypeSupported()`, règles d'ajout (pourquoi un segment est refusé), `ManagedMediaSource`                                                                                                                     |
| HTML — media elements (WHATWG)       | `play()` rejeté sans geste, `crossOrigin`, `currentSrc`, événements                                                                                                                                                            |
| Autoplay Policy Detection (W3C)      | `navigator.getAutoplayPolicy()` où il existe                                                                                                                                                                                   |
| Media Capture and Streams (W3C)      | `getUserMedia`, contrainte `echoCancellation` (sans signal de référence normatif)                                                                                                                                              |
| MediaStream Recording (W3C)          | `MediaRecorder`, `isTypeSupported()`                                                                                                                                                                                           |
| Audio Output Devices API (W3C)       | `setSinkId()` sur un élément ou un `AudioContext`                                                                                                                                                                              |
| `requestVideoFrameCallback` (WICG)   | savoir quelle image vidéo vient d'être présentée (`mediaTime`, `presentedFrames`)                                                                                                                                              |
| WebCodecs (W3C)                      | décoder image par image hors de `<video>`                                                                                                                                                                                      |
| Fetch (WHATWG) et CSP niveau 3 (W3C) | CORS des médias lus par Web Audio ; directives `media-src` (élément, `blob:` d'un lecteur MSE), `connect-src` (requêtes d'un lecteur MSE), et celle qui régit le chargement d'un module de worklet                             |
