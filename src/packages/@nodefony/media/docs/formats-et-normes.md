---
title: "Formats et normes"
lang: fr
module: "@nodefony/media"
topic: media-formats-normes
audience: [developer]
tags: [media, formats, codecs, normes]
tests: none
status: experimental
order: 260
updated: 2026-12-31
source: "format"
---

# Formats et normes

> Avant de choisir un format ou d'annoncer une conformité, vois ce que la lib lit, écrit et mesure, et le texte officiel derrière.

📍 [Média](index.md) › Référence › **Formats et normes**

## Lexique

| Terme     | Sens                                              |
| --------- | ------------------------------------------------- |
| Conteneur | L'emballage : il range les pistes et leurs dates. |
| Codec     | La compression d'une piste.                       |
| LUFS      | L'unité de l'intensité sonore perçue.             |

## Qu'est-ce que la lib lit et écrit ?

La lib ouvre et fabrique des **conteneurs**. Elle ne contient **aucun codec** : c'est le navigateur, ou ton ffmpeg, qui compresse et décompresse.

| Conteneur                | Lire       | Écrire            |
| ------------------------ | ---------- | ----------------- |
| MP4, entier ou découpé   | oui        | découpé seulement |
| MPEG-TS, pour le HLS     | oui        | oui               |
| Manifeste HLS            | oui        | oui               |
| Matroska, WebM, WAV, Ogg | pas encore | pas encore        |

| Codec dans un MP4           | Lire la piste | Écrire la piste |
| --------------------------- | ------------- | --------------- |
| H.264, H.265, AV1, VP9      | oui           | oui             |
| AAC, Opus, FLAC, PCM        | oui           | oui             |
| MP3, AC-3, E-AC-3           | oui           | non             |
| Sous-titres `tx3g`          | oui           | oui             |
| Sous-titres WebVTT (`wvtt`) | oui           | non             |

« Lire la piste » veut dire en sortir les données compressées. Les décoder dépend du navigateur : AC-3 et E-AC-3, par exemple, se décodent sur le serveur.

**Pas pris en charge** : DASH, HLS à faible latence, vidéos protégées (DRM).

### Le choix sûr

H.264 et AAC-LC, 48 kHz, stéréo : dans un MP4 pour un fichier, en HLS pour un direct. Pour demander à un navigateur précis, voir [Une vidéo ne se lit pas](video-qui-ne-se-lit-pas.md).

## La vision de la lib : chaque règle a son texte

Les textes ISO sont payants ; ceux de l'IETF, du W3C, de l'UIT et de l'UER cités ici se lisent gratuitement.

| Ce que tu fais                        | Le texte                                                    |
| ------------------------------------- | ----------------------------------------------------------- |
| Servir du HLS                         | [RFC 8216](https://www.rfc-editor.org/info/rfc8216)         |
| Servir un fichier par plages d'octets | [RFC 9110](https://www.rfc-editor.org/info/rfc9110)         |
| Nommer un codec (`avc1.640028`)       | [RFC 6381](https://www.rfc-editor.org/info/rfc6381)         |
| Nommer une langue (`fr`)              | [RFC 5646](https://www.rfc-editor.org/info/rfc5646)         |
| Lire ou écrire un MP4                 | [ISO/IEC 14496-12](https://www.iso.org/standard/85596.html) |
| Découper un MPEG-TS                   | [ISO/IEC 13818-1](https://www.iso.org/standard/91403.html)  |
| Comprendre une image H.264            | [UIT-T H.264](https://www.itu.int/rec/T-REC-H.264)          |
| Mesurer l'intensité sonore            | [UIT-R BS.1770](https://www.itu.int/rec/R-REC-BS.1770/en)   |
| Viser −23 LUFS                        | [EBU R 128](https://tech.ebu.ch/docs/r/r128.pdf)            |
| Lire un vumètre d'intensité           | [EBU Tech 3341](https://tech.ebu.ch/docs/tech/tech3341.pdf) |
| Descendre du 5.1 en stéréo            | [UIT-R BS.775](https://www.itu.int/rec/R-REC-BS.775/en)     |
| Placer des enceintes                  | [UIT-R BS.2051](https://www.itu.int/rec/R-REC-BS.2051/en)   |
| Placer un son entre elles             | [UIT-R BS.2127](https://www.itu.int/rec/R-REC-BS.2127/en)   |
| Régler avec la mire                   | [SMPTE RP 219-1](https://pub.smpte.org/doc/rp219-1/)        |
| Régler le noir (PLUGE)                | [UIT-R BT.814](https://www.itu.int/rec/R-REC-BT.814/en)     |
| Caler le son sur l'image              | [EBU R 37](https://tech.ebu.ch/docs/r/r037.pdf)             |

### En code : nommer ce que contient un fichier

```ts
import { blobByteSource } from "@nodefony/media/web/container";
import { Mp4Demuxer } from "@nodefony/media/format/mp4/demux";

export async function describe(file: File): Promise<string[]> {
  const demuxer = new Mp4Demuxer(blobByteSource(file));
  const info = await demuxer.open();
  await demuxer.close();
  return info.tracks.map((track) =>
    track.kind === "audio" || track.kind === "video"
      ? `${track.kind} ${track.config.codec}`
      : track.kind,
  );
}
```

Pour un MP4 courant, tu dois lire `video avc1.…` et `audio mp4a.40.2`. Le fichier n'est pas chargé en entier.

## Pièges

- **Confondre conteneur et codec** : un `.mp4` peut contenir une image que ton navigateur ne lit pas.
- **Se fier à l'extension** : la lib regarde les premiers octets, pas le nom.
- **L'intensité au-dessus de 48 kHz** : la dernière édition de BS.1770 (BS.1770-6) demande de couper au-dessus de 24 kHz, ce que la mesure de la lib ne fait pas. À 48 kHz et en dessous, rien ne change.
- **Viser −23 LUFS partout** : c'est la cible de la télédiffusion européenne, pas une loi du web.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [Une vidéo ne se lit pas](video-qui-ne-se-lit-pas.md) · [Niveaux et vumètres](niveaux-et-vumetres.md)
- Ce qu'un navigateur sait encoder et décoder : [registre des codecs WebCodecs](https://www.w3.org/TR/webcodecs-codec-registry/).
