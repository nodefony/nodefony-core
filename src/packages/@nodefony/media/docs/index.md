---
title: "@nodefony/media — le son et l'image du navigateur"
navTitle: media
lang: fr
module: "@nodefony/media"
topic: overview
audience: [developer]
tags: [module, média, audio, vidéo]
status: draft
updated: 2026-12-30
source: "src/packages/@nodefony/media/docs/index.md"
---

# media

> Le son et l'image dans le navigateur : console audio, sources, lecteur, enregistrement. Et la
> moitié serveur dont ils ont besoin.

Paquet **expérimental**, en construction : la bibliothèque du navigateur n'y est pas encore. Le
module ne porte aujourd'hui que sa moitié serveur.

## Configuration

```ts
use("@nodefony/media", {}),
```

| Clé         | Défaut | Rôle                                                                       |
| ----------- | ------ | -------------------------------------------------------------------------- |
| `blobMedia` | `true` | ajoute `media-src 'self' blob:` à la politique de contenu de l'application |

Un lecteur HLS et un enregistrement relu dans la page passent par une URL `blob:`. Sans cette
autorisation, la politique par défaut la refuse et l'écran reste noir. `false` : l'application règle
`media-src` elle-même, par `headers.cspSources` de `@nodefony/security`.
