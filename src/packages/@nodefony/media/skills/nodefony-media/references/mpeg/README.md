# Syntaxe officielle des boîtes MP4 (groupe MPEG)

Copie NON MODIFIÉE de `data/standard_features/` du dépôt
[MPEGGroup/FileFormatConformance](https://github.com/MPEGGroup/FileFormatConformance)
(cadre de conformité d'ISO/IEC 14496-32), commit `767a5bcb9fa4` du 2025-05-29,
relevée le 2026-12-11. Licence : The Clear BSD License (`LICENSE`, gardée
avec la copie).

Pour chaque boîte, groupe d'échantillons, marque ou gestionnaire : son
code (`fourcc`), ses conteneurs, ses versions et drapeaux, et sa **syntaxe
normative** (`syntax`, la classe telle qu'elle est écrite dans la norme).

| Dossier     | Norme                                | Édition décrite (`spec_info.json`)        |
| ----------- | ------------------------------------ | ----------------------------------------- |
| `14496-12/` | ISO base media file format (le MP4)  | 7ᵉ édition, 2022 — la 8ᵉ (2026) est parue |
| `14496-14/` | MP4 file format                      | non précisée                              |
| `14496-15/` | H.264 et H.265 dans un MP4 (`avcC`…) | 6ᵉ édition, 2022 — la 7ᵉ (2024) est parue |
| `14496-30/` | sous-titres dans un MP4 (`wvtt`…)    | non précisée                              |

Ce que ces fichiers donnent : la SYNTAXE (champs, tailles, conditions). Ce
qu'ils ne donnent pas : la SÉMANTIQUE (ce que veut dire chaque champ, les
« shall ») — elle reste dans le texte ISO, payant. Une règle qui ne
s'appuie que sur la sémantique se marque « non vérifié ».

Chercher une boîte :

```sh
node -e 'for (const b of require("./14496-12/boxes.json").entries) if (b.fourcc === "trun") console.log(b.syntax)'
```
