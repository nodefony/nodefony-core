---
title: "Écoutes et sorties"
lang: fr
module: "@nodefony/media"
topic: media-ecoutes-et-sorties
audience: [developer]
tags: [media, audio, solo, auxiliaire, sortie, N-1]
tests: none
status: experimental
order: 120
updated: 2026-12-31
source: "web/console"
---

# Écoutes et sorties

> « Je veux écouter une tranche sans que l'antenne l'entende, et envoyer à l'invité tout sauf sa propre voix. » Le solo est pour toi ; les sorties sont pour les autres.

📍 [Média](index.md) › Son › **Écoutes et sorties**

## Lexique

| Terme      | Sens                                                                     |
| ---------- | ------------------------------------------------------------------------ |
| Solo       | Écouter un point de la console, sans toucher à ce qui part.              |
| PFL        | Solo pris avant le fader.                                                |
| AFL        | Solo pris après le fader.                                                |
| Auxiliaire | Un bus à part, nourri par les envois des tranches.                       |
| N-1        | Un mélange de tout, sauf une source (mix-minus) : le retour d'un invité. |
| Sortie     | Une source (un bus ou un N-1), une destination, un retard, un fader.     |

## Qu'est-ce qu'une écoute, qu'est-ce qu'une sortie ?

![Les touches d'une tranche : affectation aux bus, MUTE, SOLO, DUCK et N-1.](images/strip-mute-solo-n-800.webp "SOLO change ce que tu écoutes, jamais ce qui part.")

1. L'affectation : vers quels bus part la tranche.
2. Mute : la tranche se tait partout, en fondu.
3. Solo : tu l'écoutes seule.
4. Duck : cette musique baisse quand une voix parle.
5. N-1 : cette tranche est retirée de son propre retour.

![Les envois d'une tranche : deux rotatifs auxiliaires avec leurs touches PRE et M, et l'envoi LFE.](images/strip-sends-n-800.webp "Un envoi copie la tranche vers un bus.")

1. Les envois auxiliaires, chacun à son niveau.
2. PRE : la copie part avant le fader.
3. M : couper ce seul envoi.
4. L'envoi vers le canal de grave (LFE).

![La page Sorties : chaque appareil de sortie et ce qu'il joue.](images/outputs-1600.webp "Une sortie est un appareil et ce qu'on lui envoie : le programme, une écoute, un auxiliaire.")

Une sortie prend un bus et l'envoie quelque part :

| Destination                             | Ce que c'est                                           |
| --------------------------------------- | ------------------------------------------------------ |
| `{ kind: "context" }`                   | Le programme : le master vers la carte son. Une seule. |
| `{ kind: "context", channels: [2, 3] }` | Un retour sur d'autres prises de la même carte.        |
| `{ kind: "stream" }`                    | Un flux, pour un enregistreur ou une liaison.          |

Ce que tu dois entendre : en solo, ton écoute change et le vumètre du master ne bouge pas.

## La vision de la lib : une sortie est un objet

```ts
import type { IConsole } from "@nodefony/media/web";

export function openReturns(desk: IConsole): MediaStream | null {
  desk.setSoloMode("pfl"); // ou "afl"
  desk.channel("guest")?.solo(true); // pour toi seul
  desk.addAux("stage", "Retour scène");
  desk.channel("host")?.send("stage", { db: -6, pre: true });
  const stage = desk.addOutput("stage-out", {
    source: "stage",
    destination: { kind: "context", channels: [2, 3] },
    format: "stereo",
  });
  stage.fader(-3);
  // Le retour de l'invité : tout le master, sauf lui.
  return desk.createMixMinus("guest-return", {
    from: "master",
    exclude: ["guest"],
  }).stream;
}
```

## Pièges

- Une sortie en flux est en mono par défaut : demande `format: "stereo"`.
- Un envoi pré-fader ignore le fader, pas le mute.
- Un auxiliaire ne s'entend nulle part tant que tu n'en fais pas une sortie.
- Une sortie en flux n'est pas calée à l'échantillon sur le programme : `aligned` vaut `false`. Voir [Caler une enceinte de rappel](enceinte-de-rappel.md).
- Un N-1 par invité coûte cher : N invités, N × (N − 1) envois.
- Une prise de la carte déjà tenue, ou absente, est refusée par une erreur `MediaGraphError` (`unsupported`).

## Pour aller plus loin

- ⬆️ **Retour au hub** : [Média](index.md)
- Ensuite : [Stéréo, multicanal, casque](stereo-multicanal-casque.md) · [Le trajet du signal](trajet-du-signal.md)
- Mono par défaut d'un flux : [RFC 7587](https://www.rfc-editor.org/info/rfc7587).
