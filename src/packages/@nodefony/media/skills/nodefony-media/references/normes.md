# Normes — ce qui fait foi pour le son et la vidéo du navigateur

> Une affirmation sur un format se vérifie dans sa norme, pas dans un article — et rien ne
> s'écrit « parce que ffmpeg fait comme ça » : chaque choix cite sa norme et sa section ; ce qui
> ne s'appuie que sur une norme non lue est marqué « non vérifié ». Les textes **libres** sont
> **hors ligne** : les RFC dans `references/rfc/` (IETF Trust, BCP 78 : copie intégrale permise),
> les specs W3C dans `references/w3c/` (W3C Software and Document License : copie permise avec
> sa notice, gardée dans chaque fichier, non modifié). Les normes ISO/IEC et 3GPP ne sont **pas
> libres** — même gratuites, elles ne se redistribuent pas, et ce skill est publié : seules leurs
> références sont ici ; une copie achetée reste hors de tout dépôt. Les specs W3C/WHATWG sont
> vivantes : la copie est datée, l'amont fait foi.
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
| `rfc9639.txt`                        | FLAC (format, en-têtes, ordre des canaux)                 | en vigueur (2024)                                                                            | `STREAMINFO` (la `description` WebCodecs), ordre des canaux §9.1.3, FLAC natif         |
| `rfc7845.txt`                        | Opus dans Ogg : `OpusHead`, pré-saut, tables de canaux    | en vigueur, **mise à jour par RFC 8486**                                                     | `dOps` d'un MP4 en reprend les champs ; familles de canaux §5.1.1 ; pré-saut §4.2      |
| `rfc8486.txt`                        | Opus : familles de canaux 2 et 3 (ambisonie)              | en vigueur                                                                                   | ce qu'une famille 2 ou 3 veut dire avant de la refuser                                 |
| `rfc3533.txt`                        | Ogg (pages, flux logiques)                                | en vigueur (informative)                                                                     | le lecteur Ogg (#1231)                                                                 |
| `rfc9559.txt`                        | Matroska (EBML, éléments, `Cues`, `BlockGroup`)           | en vigueur (2024)                                                                            | le lecteur et l'écrivain Matroska / WebM (#1230)                                       |
| `rfc9110.txt`                        | HTTP (sémantique) — requêtes partielles §14               | en vigueur                                                                                   | `Range`, `206`, `Content-Range` : lire un fichier distant par plages                   |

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

## Hors ligne (`references/w3c/`, relevé le 2026-12-11)

| Fichier                                                                    | Spec                                                  | Statut au relevé               | Y aller pour                                                                                                                                         |
| -------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webvtt1.html`                                                             | WebVTT : le format des sous-titres du web             | Candidate Recommendation       | syntaxe d'une phrase (cue), réglages, `VTTCue` ; ce qu'un sous-titre de MP4 devient à l'affichage                                                    |
| `mse-byte-stream-format-isobmff.html`                                      | ce qu'un navigateur exige d'un MP4 fragmenté (MSE)    | Group Note                     | segment d'initialisation, segment de média, ce qui fait refuser un fragment                                                                          |
| `webcodecs-codec-registry.html`                                            | registre des codecs de WebCodecs                      | registre                       | quels codecs, quelle page d'enregistrement                                                                                                           |
| `webcodecs-{avc,hevc,aac,flac,opus,pcm,av1,vp9}-codec-registration.html`   | chaîne de codec et `description` attendues, par codec | Group Note                     | la forme exacte de `config.codec` et de `config.description` que rend le lecteur de conteneur                                                        |
| `mediacapture-streams.html` (relevé le 2026-12-17)                         | Media Capture and Streams : micros, caméras, pistes   | Candidate Recommendation Draft | `getSettings()` (§4.3.8), contraintes (§4.3.7, §4.3.9), appareils cachés avant l'accord (§9.2.2), `groupId` (§9.3), `devicechange` (§9.5)            |
| `screen-capture.html` (relevé le 2026-12-17)                               | Screen Capture : `getDisplayMedia`                    | Working Draft                  | `getDisplayMedia` (§5.1), `suppressLocalAudioPlayback`, `displaySurface` (§5.4)                                                                      |
| `webaudio.html` (relevé le 2026-12-18, Editor's Draft du 17 novembre 2026) | Web Audio API 1.1                                     | Editor's Draft                 | canaux par nœud (tableaux « Property / Value » de §1.8 à §1.31 : `channelCount`, contraintes), descente 5.1 → stéréo (§4.5), ordre des canaux (§4.2) |

Amont : `https://www.w3.org/TR/<nom du fichier sans .html>/` ; `webaudio.html` : `https://webaudio.github.io/web-audio-api/` (le brouillon de l'éditeur).

## Hors ligne (`references/mpeg/`) : la syntaxe officielle des boîtes MP4

Le groupe MPEG publie lui-même, sous licence libre (Clear BSD), la **syntaxe**
de chaque boîte, groupe d'échantillons, marque et gestionnaire de ses normes de
format de fichier (cadre de conformité d'ISO/IEC 14496-32) : copie non modifiée
dans `references/mpeg/` (voir son `README.md` : édition décrite, commit,
recherche d'une boîte). C'est la source qui fait foi pour **les champs et leurs
tailles** d'une boîte de 14496-12 (7ᵉ éd.), -14, -15 (6ᵉ éd.) et -30 ; la
**sémantique** (ce que veut dire un champ, les « shall ») reste dans le texte
ISO, non libre — une règle qui ne repose que sur elle est « non vérifiée ».

Le même dépôt (`MPEGGroup/FileFormatConformance`, Git LFS) porte les **fichiers
de conformité** officiels (ISOBMFF, NALu, 3GP…) : des MP4 à faire lire par
`Mp4Demuxer`, en plus des fixtures ffmpeg. Le logiciel de référence de 14496-12
est `MPEGGroup/isobmff` (`libisomediafile`) : une seconde mise en œuvre à
comparer, licence non déclarée — le lire, ne rien en copier.

## Libres à lire, licence de copie non établie (références seules)

| Spec                                                                             | Où                                                         | Pour                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AV1 Codec ISO Media File Format Binding (AOM)                                    | `https://aomediacodec.github.io/av1-isobmff/`              | `av01`, `av1C`                                                                                                                                                                                                                                     |
| Opus in ISOBMFF                                                                  | `https://opus-codec.org/docs/opus_in_isobmff.html`         | `Opus`, `dOps`, amorçage par `elst` et `roll`                                                                                                                                                                                                      |
| VP Codec ISO Media File Format Binding                                           | `https://www.webmproject.org/vp9/mp4/`                     | `vp09`, `vpcC`                                                                                                                                                                                                                                     |
| FLAC in ISOBMFF (Xiph)                                                           | `https://github.com/xiph/flac/blob/master/doc/isoflac.txt` | `fLaC`, `dfLa`                                                                                                                                                                                                                                     |
| QuickTime File Format (Apple)                                                    | `developer.apple.com` (QTFF)                               | les boîtes héritées de QuickTime, `.mov`, `lpcm`, `sowt`, `twos` ; « Subtitle media » (type `sbtl`), « Subtitle sample description », « Subtitle track header size and placement » (région en bas, 15 % de la hauteur), lus le 2026-12-11 pour D15 |
| DASH-IF IOP Part 9 « Text » V5.0.0 (2022-01)                                     | `dashif.org` (PDF)                                         | §5.1.1 « Text tracks » : `Role` `urn:mpeg:dash:role:2011`, `subtitle` (défaut) ou `caption` — valeurs écrites dans la boîte `kind` (D15)                                                                                                           |
| HTML Living Standard (WHATWG)                                                    | `https://html.spec.whatwg.org/multipage/system-state.html` | §8.10.1.1 « Client identification » : `navigator.vendor` vaut `""`, `"Apple Computer, Inc."` ou `"Google Inc."` — ce qui repère WebKit sans lire le User-Agent (`exclusiveCapture`), lu le 2026-12-17                                              |
| Sourcing In-band Media Resource Tracks (W3C, brouillon non officiel, 2015-04-26) | `dev.w3.org/html5/html-sourcing-inband-tracks/`            | §2.3 rôle DASH `caption` → piste `captions`, `subtitle` → `subtitles` ; §4.2, §4.3 pistes texte ISOBMFF et `tx3g` — ce que fait le lecteur (D7)                                                                                                    |

## Normes ISO/IEC, 3GPP, UIT, SMPTE et UER (références seules)

| Norme                                    | Objet                                                                                     | Les points qui comptent ici                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ISO/IEC 13818-1 (MPEG-2 Systems)         | flux de transport (TS) : paquets de 188 octets, PAT/PMT, PES, PCR                         | paquet nul : PID `0x1FFF` ; `PES_packet_length` ; champ d'adaptation (bourrage)                                                                                                                                                                                                                                                                |
| ISO/IEC 14496-10 / UIT-T H.264           | vidéo AVC                                                                                 | §7.3 (SPS, PPS, en-tête de tranche) ; IDR (NAL 5) ; `field_pic_flag` (PAFF) ; MMCO (§8.2.5)                                                                                                                                                                                                                                                    |
| ISO/IEC 14496-12:2026 (ISOBMFF), éd. 8   | MP4 et MP4 fragmenté : `moov`, `moof`, `trun`, listes d'édition                           | une piste par `trak` ; un échantillon par entrée de `trun` ; `ipcm`/`chnl` (avec ISO/IEC 23003-5), `mett` ; payante (iso.org/standard/85596)                                                                                                                                                                                                   |
| ISO/IEC 14496-15:2024, éd. 7             | H.264 et H.265 dans MP4 : `avcC`, `hvcC`                                                  | taille du préfixe de longueur des NAL ; SPS/PPS dans l'init ; annexe E : chaînes `avc1.…`/`hvc1.…` (RFC 6381) ; 235 p., 227 CHF (iso.org/standard/89118)                                                                                                                                                                                       |
| ISO/IEC 14496-30:2018 (+ Amd 1:2022)     | sous-titres dans MP4 : `wvtt` (WebVTT), TTML                                              | payante (iso.org/standard/75394)                                                                                                                                                                                                                                                                                                               |
| ISO/IEC 14496-32                         | logiciel de référence et conformité du format de fichier                                  | couvre 14496-12, -14, -15, -30 : fichiers de conformité à essayer                                                                                                                                                                                                                                                                              |
| 3GPP TS 26.245                           | 3GPP Timed Text : `tx3g`                                                                  | sous-titres d'un MP4 lus nativement par Apple et VLC ; gratuite à lire (V19.0.0, 2025-10 : ETSI TS 126 245, PDF sur etsi.org ; 3gpp.org), non copiable — relue le 2026-12-11 pour D15 (§5.1, §5.2 UTF-8/UTF-16, §5.4 polices, §5.7 région et calque, §5.9 langue, §5.13 `text`, §5.14 `nmhd`, §5.15, §5.16 `tx3g` + `ftab`, §5.17 échantillon) |
| ISO/IEC 14496-3                          | audio AAC, en-tête ADTS                                                                   | HE-AAC (SBR) et HE-AACv2 (PS) : signalisation implicite ou explicite                                                                                                                                                                                                                                                                           |
| ISO 639-2                                | codes de langue à trois lettres                                                           | `qaa`–`qtz` réservés à l'usage local (VO, audiodescription par convention de diffuseurs) ; HLS attend, lui, une étiquette RFC 5646 (`fr`) : comparer par `canonicalLang`                                                                                                                                                                       |
| UIT-R BS.1770 / EBU R128 / EBU Tech 3341 | intensité sonore (LUFS), crête vraie, vumètre EBU                                         | cible de diffusion −23 LUFS ; momentané 400 ms, court terme 3 s, intégré à portes                                                                                                                                                                                                                                                              |
| UIT-R BS.2127-1 (11/2023)                | le rendu ADM (« ADM renderer ») : objets, canaux, scènes vers une disposition d'enceintes | §6.1.2 régions (triangle VBAP, n-gone virtuel, quadrilatère) ; §6.1.3 couches vides complétées (copies à ±30°, zénith et nadir virtuels) ; §7.3.8 étendue (sphère de 1 652 directions, poids en « stade », fondu de 10°, distance qui élargit) — D23, détail : [`bs2127.md`](bs2127.md) ; code de référence UER `ear` (BSD)                    |
| UIT-R BS.2076-2 (ADM)                    | le modèle de métadonnées audio : objets, positions, `width`/`height`/`depth`              | les paramètres d'étendue repris tels quels par `ISourcePosition` (degrés, 0 … 360)                                                                                                                                                                                                                                                             |
| UIT-R BS.2051-3                          | les dispositions d'enceintes de la production (0+5+0, 0+7+0, 4+5+0…)                      | angles nominaux et tolérances des dispositions ; `SPEAKER_LAYOUTS`                                                                                                                                                                                                                                                                             |
| UIT-R BS.775-4                           | le 5.1 et sa descente en stéréo                                                           | avant ±30°, surrounds 100° … 120° ; tableau 2 de la descente (`downmixMatrix`) ; LFE hors descente                                                                                                                                                                                                                                             |
| UER R 37 (2007)                          | l'écart de temps entre l'image et le son                                                  | à la sortie d'une chaîne : le son au plus 40 ms en avance, 60 ms en retard ; par étage : 5 ms en avance, 15 ms en retard — le verdict du banc `synchro` (ADR D19, étape 5) ; tech.ebu.ch                                                                                                                                                       |
| UER R 49 (1999)                          | les signaux d'identification et d'alignement des échanges                                 | Table 1 : 1 kHz mono ; Table 2 : la gauche coupée 0,25 s toutes les 3 s, et l'amorce — 8 s d'appel puis 2 s de noir et de silence (`LEADER_S`, `LEADER_FLASH_S`) ; tech.ebu.ch                                                                                                                                                                 |
| UER R 68 (2000)                          | le niveau d'alignement en numérique                                                       | Table 1, note 2 : crête à 1/8 de la pleine échelle (−18,06 dBFS) — `EBU_R68_CREST`, le son d'alignement et le blip ; tech.ebu.ch                                                                                                                                                                                                               |
| UIT-R BT.1359-1 (1998)                   | le décalage relatif du son et de l'image en radiodiffusion                                | les seuils de détection et d'acceptabilité (le son en avance se voit plus vite qu'en retard) ; lue pour situer R 37, aucun chiffre repris dans le code                                                                                                                                                                                         |
| SMPTE RP 219-1:2014                      | la mire de barres HD, réductible en SD (reprise d'ARIB STD-B28)                           | §4.1, Figure 1 : les quatre motifs et les sous-motifs `*1` à `*6` (`IColorBarsLook` : `gray1`, `gray4`, `chroma`, `extremes`) ; §4.2 : fronts de 55 ns de 10 à 90 % (`riseNs`) ; annexe B : 8, 10, 12 bits ; annexe C : les largeurs, jeu « entiers pairs » — `colorBars`, `colorBarsSource` (D19) ; © SMPTE, à lire sur smpte.org             |
| UIT-R BT.471-1                           | les barres de couleur, nomenclature                                                       | Figure 1 b : 100/0/75/0, les « barres UER », huit barres plein écran — `pattern: "ebu"`                                                                                                                                                                                                                                                        |
| UIT-R BT.709-6                           | la HD : primaires, matrice Y'CbCr, quantification                                         | tableau 3, items 3.2 à 3.5 : Y'CbCr et plage réduite (Y 16–235 en 8 bits, 64–940 en 10) — le `colorSpace` d'`IYuvImage` (`bt709`, `fullRange: false`)                                                                                                                                                                                          |
| UIT-R BT.814-4                           | le réglage du noir et du gain d'un écran (PLUGE)                                          | annexe 2 (normative) : Tables 2, 4 et 5, Figure 2 — plages à ±2 % autour du noir (Y 8 bits 12 et 20), carré blanc 100 % ; l'ordre des fines bandes et le 720p ne sont pas donnés, choisis [A] — `pluge`, `plugeSource` (D19)                                                                                                                   |
| SMPTE RP 155-2004                        | le niveau de référence du son numérique                                                   | §2.1 : sinus 1 kHz de crête 0CCD sur 16 bits, −20 dBFS ; §2.3 : sans préaccentuation — `SMPTE_RP155_CREST`, le réglage `crest` de `lineup`                                                                                                                                                                                                     |
| UER Tech 3304 (2009)                     | l'identification des voies d'un programme multicanal                                      | §4.1 : BLITS, recommandé pour le 5.1 ; §4.2 : la séquence multicanal (1 kHz sur toutes les voies, puis chaque voie seule dans le sens horaire depuis l'avant gauche, LFE à 80 Hz) — le 7.1 : L, C, R, SR, BR, BL, SL ; Figure 1 : la gauche coupée en fin de période — `lineup` (D19) ; tech.ebu.ch                                            |
| UIT-R BS.1726                            | le signal d'alignement des échanges internationaux                                        | recommande 1 : choisir un niveau d'alignement et le DÉCLARER avec le signal — `ILineup.crest`, déclaré sur la tranche de la console                                                                                                                                                                                                            |
| SMPTE ST 2095-1:2023                     | le bruit rose à bande limitée                                                             | Table 1 : 10 Hz à 22,4 kHz (−3 dB), facteur de crête 11,5 à 12 dB, −21,5 dBFS RMS (−18,5 AES17), période d'au moins 10 s, chaque tiers d'octave de 20 Hz à 16 kHz à ±0,25 dB ; l'annexe D (générateur d'exemple, informative) n'est pas reprise — `calibrationNoise`, `ST2095_RMS_DBFS`                                                        |
| UER Tech 3276, UIT-R BS.1116-3           | l'écoute de référence                                                                     | Tech 3276 §2.5 et BS.1116-3 §8.4.1 : le niveau du signal d'alignement, −18 dBFS ; ni l'une ni l'autre ne dit RMS ou AES17 (3 dB d'écart, ST 2095-1 §4.6-4.8) : RMS ici [A] — `ALIGNMENT_RMS_DBFS`                                                                                                                                              |

Non lus, cités par les textes ci-dessus — ne rien en tirer sans les lire : UIT-R BT.2111 (barres
pour la HDR : hors sujet tant que la lib sort du BT.709), ARIB STD-B28, SMPTE ST 55 et UER Tech 3203
(amorces de film), UIT-R BS.645. Les PDF de l'UER sont librement téléchargeables sur
`tech.ebu.ch`, ceux de la SMPTE cités ici sur `smpte.org` : sous copyright, ils ne se copient
pas dans le dépôt. Le relevé complet, avec ce qui est vérifié ([V]) ou non : la veille
`adr/veille-mire-2026-12-18.md`.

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
