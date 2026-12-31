---
title: "Les sources"
lang: fr
module: "@nodefony/media"
topic: media-sources
audience: [developer]
tags: [media, sources, micro, camera, fichier]
tests: none
status: experimental
order: 170
updated: 2026-12-31
source: "web/sources"
---

# Les sources

> Micro, caméra, radio, fichier, écran partagé : tu veux les ouvrir de la même façon, et remplacer l'une par l'autre sans toucher au reste.

📍 [Média](index.md) › Image › **Les sources**

## Lexique

| Terme    | Sens                                                                   |
| -------- | ---------------------------------------------------------------------- |
| Source   | Ce qui apporte un son, une image, ou les deux.                         |
| Pilote   | Ce qui sait ouvrir un type de source.                                  |
| Registre | L'objet qui ouvre les sources et dit qui s'en sert.                    |
| Tranche  | La voie de la console où la source entre.                              |
| Geste    | Un clic ou une touche : le navigateur l'exige pour un micro ou un son. |

## Qu'est-ce qu'une source ?

Un objet avec un son, une image, un état, et parfois une lecture (un fichier se met en pause, une radio non). Une caméra avec son micro est **une** source, donc une seule tranche.

```mermaid
flowchart LR
  A["Pilote<br/>micro"] --> D["Registre"]
  B["Pilote<br/>caméra"] --> D
  C["Pilote<br/>fichier"] --> D
  D --> E["Source<br/>ouverte"]
  E -- son --> F["Tranche"]
  E -- image --> G["Régie<br/>image"]
```

![La tête d'une tranche : l'entrée, le nom, le type de source, la crête d'entrée et le gain.](images/strip-head-n-800.webp "Une console construite avec la lib : le type de la source décide des réglages permis.")

1. L'entrée : la source branchée sur la tranche.
2. Le nom, et le type de source.
3. La crête d'entrée : elle bouge dès que la source fournit du son.
4. Le gain, à baisser si la crête monte au rouge.

## La vision de la lib : un pilote par type

| Pilote                                     | Ouvre                                                       | Essayé                             |
| ------------------------------------------ | ----------------------------------------------------------- | ---------------------------------- |
| `micDriver`                                | Un micro, sans traitement du navigateur                     | Chrome ; jamais Firefox            |
| `cameraDriver`                             | Une caméra et son micro, 1280 × 720 à 25 images par seconde | Chrome, Safari ; jamais Firefox    |
| `shareDriver`                              | Un écran, une fenêtre ou un onglet                          | Chrome ; Safari refuse une fenêtre |
| `httpStreamDriver`                         | Une radio sur le web                                        | Chrome, Safari                     |
| `hlsDriver`                                | Un flux HLS, son et image                                   | Chrome                             |
| `fileDriver`                               | Un fichier local, une source par piste son                  | Chrome                             |
| `barsDriver`, `plugeDriver`, `noiseDriver` | Mire, réglage du noir, bruit                                | Chrome                             |

### En code

```ts
import type { IAudioGraph, IConsole } from "@nodefony/media/web";
import {
  cameraDriver,
  createSources,
  isSourceError,
  micDriver,
  openStrip,
} from "@nodefony/media/web/sources";

export async function wireMic(
  graph: IAudioGraph,
  desk: IConsole,
  button: HTMLButtonElement,
): Promise<void> {
  const sources = createSources(
    {
      context: graph.context,
      element: (element, transport) =>
        graph.elementNode({ element, transport }),
      input: (input) => graph.inputNode(input),
    },
    { mic: micDriver("Micros"), camera: cameraDriver("Caméras") },
  );
  await sources.types.mic.prepare(); // AVANT le geste
  button.onclick = async () => {
    try {
      const mic = await sources.types.mic.open({}); // DANS le geste
      openStrip(desk, "voice", { source: mic }, { sources, closed: true });
    } catch (e) {
      if (!isSourceError(e)) throw e;
      console.warn(e.reason);
    }
  };
}
```

Le navigateur demande l'accès au micro. La tranche s'ouvre fermée (`closed`) : monte son fader, tu dois voir le vumètre bouger, puis t'entendre.

### Changer de source sans changer de tranche

```ts
import type { IConsoleSource, ISourceStrip } from "@nodefony/media/web/sources";

export async function swap(
  strip: ISourceStrip,
  next: IConsoleSource,
): Promise<void> {
  await strip.setInput({ source: next }, { closed: true });
}
```

Entre deux sources du même genre, le passage est un fondu de 30 ms. Sinon la tranche est refaite, avec environ 0,2 s de silence.

### Savoir où en est une source

| `state.phase` | Ce qui se passe                                                    |
| ------------- | ------------------------------------------------------------------ |
| `ready`       | Elle fournit.                                                      |
| `waiting`     | Elle attend : réseau, appareil occupé.                             |
| `lost`        | Perdue. Un direct ou un appareil se reprend seul quand il revient. |
| `closed`      | Finie. Un partage d'écran arrêté par la personne finit ici.        |

| `reason` d'un refus | À dire                                      |
| ------------------- | ------------------------------------------- |
| `denied`            | L'accès a été refusé, ou le geste manquait. |
| `missing`           | Aucun appareil trouvé.                      |
| `busy`              | Déjà ouverte ici : reprends celle-là.       |
| `unsupported`       | Ce navigateur ne sait pas le faire.         |

D'autres raisons existent (`limit`, `format`, `network`, `aborted`, `failed`) et la liste peut s'allonger : garde un message par défaut.

## Pièges

- **Appeler `prepare()` dans le geste** : le temps de chargement peut faire perdre le geste. Appelle-le quand tu montres le choix.
- **Croire que le registre ferme** : il compte, il ne ferme rien. Appelle `source.close()` pour éteindre un micro.
- **Un micro et des enceintes** : le micro n'a pas d'anti-écho par défaut. Mets un casque, ou active `echoCancellation` avec `tune`.
- **Safari** ne tient qu'une seule capture par type : ouvrir un second micro coupe le premier.
- **Une radio** ne se traite pas : vumètre, fader et coupure seulement.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [Brancher une source](brancher-une-source.md) · [La régie image](regie-image.md)
- L'accès aux micros et caméras : [Media Capture and Streams](https://www.w3.org/TR/mediacapture-streams/).
