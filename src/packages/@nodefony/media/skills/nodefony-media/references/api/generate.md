# API — `@nodefony/media/generate`

> isomorphe (ECMAScript seul). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

## `@nodefony/media/generate` — les sources générées (isomorphe)

La mire, le PLUGE, le son d'alignement, le bruit de réglage et le blip de l'amorce (ADR
média, D19) : des tableaux typés calculés UNE fois, rien du DOM — la page, le
Worker du mélangeur ou un serveur les emploient de même. Chaque choix cite sa norme
(`references/normes.md`) ; ce que la norme ne dit pas est marqué [A] dans le code.

```ts
import { colorBars, lineup } from "@nodefony/media/generate";

// L'image : trois plans I420 décrits pour WebCodecs.
function barsFrame(): VideoFrame {
  const bars = colorBars({ width: 1920, height: 1080 }); // RP 219-1, 8 bits
  return new VideoFrame(bars.data, {
    format: "I420", // `bars.format` en 8 bits ; les types du DOM ne nomment pas encore I420P10 ni I420P12
    codedWidth: bars.width,
    codedHeight: bars.height,
    layout: [...bars.layout],
    colorSpace: bars.colorSpace,
    timestamp: 0,
  });
}

// Le son : un tampon à lire EN BOUCLE (phase continue d'un tour à l'autre).
function lineupTone(ctx: AudioContext): AudioBufferSourceNode {
  const tone = lineup({ sampleRate: ctx.sampleRate, channels: "7.1" }); // séquence UER
  const buffer = new AudioBuffer({
    numberOfChannels: tone.channels.length,
    length: tone.channels[0]?.length ?? 1,
    sampleRate: tone.sampleRate,
  });
  tone.channels.forEach((c, i) => {
    buffer.getChannelData(i).set(c);
  });
  // tone.crest (1/8 par défaut, EBU_R68_CREST) se DÉCLARE avec le signal (UIT-R BS.1726).
  return new AudioBufferSourceNode(ctx, { buffer, loop: true });
}
```

| Fonction                                                                                | Rend                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `colorBars({ width, height, bits?, sampleRateHz?, …IColorBarsLook })`                   | `IYuvImage` : la mire en Y'CbCr — SMPTE RP 219-1 (défaut) ou les barres UER 100/0/75/0 (`pattern: "ebu"`). Calculée en Y'CbCr et non dessinée en RGB : le PLUGE −2 % et les options sous le noir / au-dessus du blanc sont hors de ce qu'un RGB 0–255 porte. Taille paire ; 8 (défaut), 10 ou 12 bits. `sampleRateHz` : 74,25 MHz pour 1920 et 1280 de large, la forme des fronts en dépend                                        |
| `IColorBarsLook`                                                                        | l'allure, sans la taille : `pattern` (`rp219` \| `ebu`), `gray1` (40 %), `gray4` (15 %), `chroma` (`white75` \| `white100` \| `+I` \| `-I`, ce dernier met +Q en `*3`), `extremes` (sous-motifs `*5` et `*6` ensemble), `riseNs` (55). `checkColorBarsLook(look)` la vérifie SANS le calcul (le mélangeur refuse dans la page, calcule dans son Worker)                                                                            |
| `pluge({ width, height, bits? })`                                                       | `IYuvImage` : le PLUGE de UIT-R BT.814-4 (annexe 2) — fond noir, carré blanc 100 %, plages et fines bandes à ±2 % du noir                                                                                                                                                                                                                                                                                                          |
| `yuvImage(width, height, bits, data)`                                                   | `IYuvImage` : décrit pour WebCodecs (`format`, `layout` en octets, `colorSpace` BT.709 plage réduite) trois plans I420 qu'on a calculés soi-même                                                                                                                                                                                                                                                                                   |
| `lineup({ sampleRate, channels?, sequence?, crest? })`                                  | `ILineup` (`channels: Float32Array[]`, `seconds` d'un tour, `crest`) : mono 1 kHz (R 49 Table 1) ; stéréo, la gauche coupée 0,25 s toutes les 3 s (R 49 Table 2, en fin de période : Tech 3304 Figure 1) ; 5.1 BLITS (Tech 3304 §4.1, défaut) ou `sequence: "ebu"` ; 7.1 la séquence UER (§4.2 : L, C, R, SR, BR, BL, SL ; LFE 80 Hz). Les voies dans l'ordre de la lib (D14). Toutes les coupures tombent sur un passage par zéro |
| `calibrationNoise({ sampleRate, color?, rmsDbfs?, channels?, lowHz?, highHz?, seed? })` | `INoise` : bruit rose (défaut) ou blanc, ST 2095-1 Table 1 ; voies DÉCORRÉLÉES ; périodique (la période est le tampon, ≥ 10 s : la boucle n'a pas de jointure) ; déterministe (même `seed`, même signal)                                                                                                                                                                                                                           |
| `blip({ sampleRate, fps?, crest? })`                                                    | le blip de l'amorce : voir « L'amorce » sous `web/mixer`                                                                                                                                                                                                                                                                                                                                                                           |

| Constante                                         | Valeur, source                                                                           |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `EBU_R68_CREST`                                   | 1/8 de la pleine échelle en crête, −18,06 dBFS (UER R 68, Table 1 et note 2)             |
| `SMPTE_RP155_CREST`                               | 0,1, −20 dBFS (SMPTE RP 155 §2.1)                                                        |
| `ST2095_RMS_DBFS`                                 | −21,5 dBFS RMS, le bruit rose de ST 2095-1                                               |
| `ALIGNMENT_RMS_DBFS`                              | −18 dBFS RMS, le niveau d'alignement de l'écoute de référence (Tech 3276 §2.5) [A : RMS] |
| `LEADER_S`, `LEADER_FLASH_S`, `LEADER_LAST_DIGIT` | 10, 2, 3 : l'amorce de R 49 (8 s d'appel, 2 s de noir), le dernier chiffre affiché       |

**Erreurs** : `GenerateError`, `reason` `"size"` (taille impaire, nulle, trop grande) ou
`"option"` (réglage hors bornes, BLITS demandé hors 5.1). Le type ne protège pas un appelant
JavaScript ni un message reçu : chaque entrée est revérifiée.

**Pièges** :

- un `IYuvImage` en 10 ou 12 bits est un `Uint16Array` au boutisme de la machine — ce
  qu'attend `VideoFrame` (`I420P10`, `I420P12`) ;
- la mire n'est EXACTE qu'en passage direct : une mise à l'échelle, un fondu ou un encodeur
  RGB l'abîment (le sous-noir de Chrome sur macOS : `references/pieges.md` « Sources générées ») ;
- le niveau d'alignement est une CRÊTE (R 68, RP 155), le bruit une valeur EFFICACE (ST 2095-1) :
  à −18 dBFS de crête, un sinus est à −21 dBFS RMS.

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/generate`

| Export              | Nature    | Ce que c'est                                                                                          |
| ------------------- | --------- | ----------------------------------------------------------------------------------------------------- |
| `GenerateReason`    | type      | - `size` : une image de taille nulle, non entière ou impaire (le 4:2:0 demande des dimensions paires) |
| `IBlipOptions`      | interface | Réglages du blip d'une amorce.                                                                        |
| `IColorBarsOptions` | interface | La mire : sa taille, sa profondeur, et son allure ({@link IColorBarsLook}).                           |
| `ILineupOptions`    | interface | Réglages du son d'alignement.                                                                         |
| `INoiseOptions`     | interface | Réglages d'un bruit                                                                                   |
| `IPlaneLayout`      | interface | Disposition d'un plan, en OCTETS (WebCodecs `PlaneLayout`).                                           |
| `IPlugeOptions`     | interface | Réglages du PLUGE.                                                                                    |
