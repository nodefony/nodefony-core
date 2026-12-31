# API — `@nodefony/media/web/spatial`, `…/spatial/ui`, `…/spatial/ku100`

> navigateur (Web Audio, canvas 2D) ; la géométrie est pure. Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

## `@nodefony/media/web/spatial` — la spatialisation (Web Audio ; géométrie pure)

| Exports                                                                                                                                                                                                                                 | Sert à                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `createSpatializer`, `ISpatializer`, `ISpatializerOptions`, `SPATIAL_GLIDE_S`, `SPATIAL_SPEED_DEG_S`                                                                                                                                    | placer UNE source dans un mode d'écoute, et la déplacer (`place`)                                                           |
| `createDiffusion`, `IDiffusion`, `Diffusion`, `IMatrixOptions`                                                                                                                                                                          | diffuser une tranche stéréo sur des enceintes : `front`, `matrix`, `all`                                                    |
| `ListeningMode`, `ISourcePosition`, `ISpeaker`, `SpeakerLayoutName`, `SPEAKER_LAYOUTS`, `FRONT`                                                                                                                                         | le vocabulaire : mode déclaré, position, disposition                                                                        |
| `vbapPanner`, `vbapGains`, `activePair`, `frontPair`, `stereoPan`, `distanceGain`, `toCartesian`, `layoutPreset`, `LayoutPreset`, `ILayoutPresetOptions`                                                                                | la géométrie, pure (serveur compris)                                                                                        |
| `LFE_CUTOFF_HZ`, `LFE_BUTTERWORTH_Q_DB`, `LFE_SEND_DB`, `lfeChannel`                                                                                                                                                                    | l'envoi LFE d'une tranche (D24) : coupure 120 Hz, `Q` Butterworth en dB, niveau proposé −10 dB, canal LFE d'un mode         |
| `decorrelationFilters`, `decorrelationFilter`, `IDecorrelationFilter`, `bs2051Name`, `DECORRELATION_SIZE`, `DECORRELATION_DELAY`                                                                                                        | la part diffuse : les filtres de décorrélation de l'ITU-R BS.2127 §7.4 (D23 bis), purs                                      |
| `bs2127Panner`, `IBs2127Panner`, `extentMod`, `admDistance`, `BS2127_LAYER_ELEVATION`, `MAX_EXTENT`                                                                                                                                     | la hauteur et l'étendue sur les enceintes : le rendu des objets de l'ITU-R BS.2127 (D23), pur                               |
| `resolveLayout`, `layoutChannels`, `modeChannels`, `assertChannels`, `SpatialError`, `SpatialReason`                                                                                                                                    | vérifier une disposition ou une sortie, refus codés (D11)                                                                   |
| `stereoPair`, `downmixMatrix`, `loudnessWeights`, `SURROUND_WEIGHT`, `matrixSettings`, `IMatrixSettings`, `carriesDiffusion`                                                                                                            | paire stéréo, repli ITU-R BS.775, poids BS.1770-4 : purs (serveur compris)                                                  |
| `discreteRoute`, `IDiscreteRoute`, `centreChannel`, `HeadphonesRender`, `createDiscrete`, `createScene`                                                                                                                                 | une source multicanale 5.1/7.1 (D21) : sa matrice vers le mode, son canal central, son rendu au casque, sa scène qui tourne |
| `createBinauralDecoder`, `IBinauralDecoder`, `createVirtualSpeakers`, `IVirtualSpeakers`, `IBinauralFilters`, `binauralFiltersAt`, `sphericalHarmonics`, `AMBISONIC_ORDER`, `busChannels`, `HEADPHONE_DIRECT`, `HEADPHONE_BUS_CHANNELS` | le binaural (D22) : encodeur ambisonique d'ordre 3, bus casque, décodeur                                                    |
| `consolePlacement`, `createStereoRoute`, `meterChannels`, `IChannelMeters`, `IAudioStage`, `IPlacementStage`, `IPlacementSpec`, `StageShape`                                                                                            | le placement de la console (injecté), routage d'une stéréo, vumètres par canal                                              |
| `normalizeAzimuth`, `fromItuAzimuth`, `toItuAzimuth`, `nextPosition`, `isPlaneSpeaker`, `HEIGHT_ELEVATION`, `MAX_CHANNELS`, `REFERENCE_DISTANCE_M`, `DEFAULT_STEREO_WIDTH`, `FRONT_SECTOR`, `SIDE_SECTOR`                               | conventions et bornes                                                                                                       |

- **Hauteur et étendue sur les enceintes** (D23, [`bs2127.md`](../bs2127.md)) : `ISourcePosition`
  porte `width` et `height` (degrés, 0 … 360, absents : source ponctuelle). Sur une disposition
  dont la couche fait le tour (5.1, 7.1), l'élévation et l'étendue sont rendues par l'ITU-R
  BS.2127 ; au zénith, toutes les enceintes à 1/√n ; 360 × 360, toutes les enceintes ; en deçà
  de `REFERENCE_DISTANCE_M`, la source s'élargit (§7.3.8.2.1). Ailleurs (une paire seule), le
  VBAP à deux dimensions, hauteur et étendue ignorées. En stéréo et au casque, l'étendue est
  ignorée (au casque, l'élévation est rendue par l'ambisonie, D22).
  `channel.lfe(db)` (D24) : l'envoi LFE, après le fader et le mute, ½(G + D) d'une stéréo,
  Linkwitz-Riley 120 Hz, vers le LFE du mode par les mêmes bus ; `-Infinity` (défaut) fermé,
  `LFE_SEND_DB` (−10 dB) proposé à l'ouverture ; jeté en stéréo et au casque (retenu) ;
  refusé à une source multicanale.
  `diffuse` (0 … 1, D23 bis, BS.2127 §7.4) : la part décorrélée, enceinte par enceinte ;
  `createSpatializer(…, { diffuse: true })` construit les filtres (un `ConvolverNode` de 512
  points par enceinte) et retarde le direct de `DECORRELATION_DELAY` (255) échantillons ; la
  console le fait d'elle-même pour une place qui déclare `diffuse` (étage `place-diffuse`).
  `bs2127Panner(layout)` → `{ channels, point(x, y, z, out), extent(x, y, z, width, height, out) }`
  ou `null` (x à droite, y devant, z en haut ; la longueur du vecteur est la distance ADM, 1 aux
  enceintes) ; préparé une fois par disposition, sans allocation par appel.
- Le mode est **déclaré**, jamais deviné : `{ mode: "stereo" }`, `{ mode: "binaural" }` (casque),
  `{ mode: "speakers", layout: "5.1" | "7.1" | ISpeaker[] }`. Azimut en degrés, 0 devant,
  **positif à droite** (l'ITU compte à gauche : `fromItuAzimuth`).
- `createSpatializer(ctx, kind, mode, { channels?, position?, width?, decoder? })` : `input` (où
  brancher la source), `output` (2 canaux, ou ceux de la disposition ; au casque, voir « Binaural »), `place(patch)` (la source y glisse, sans
  saut), `disconnect()` (le câble amont et le fondu avant retrait restent à l'appelant).
- En mode enceintes, brancher `output` sur une destination réglée **`channelCount` = canaux de la
  disposition, `channelInterpretation = "discrete"`** : au-delà du 5.1, la spécification ne définit
  aucun mixage, et l'ordre est celui de Chromium (7.1 : L R C LFE BL BR SL SR).
- Politique : `voice` partout ; `music` placée sur enceintes, en balance au casque (jamais
  spatialisée) ; `broadcast` jamais. `createDiffusion` : `front` permis à tous, `matrix` et `all`
  à `music` seule.
- Refus `SpatialError.reason` : `empty`, `channel`, `duplicate`, `azimuth`, `coincident`,
  `channels` (sortie trop étroite pour la disposition), `front`, `option`.
- Fonctions pures, déduites de la disposition (1 à 32 canaux) :
  - `stereoPair(layout)` → `[gauche, droite]` : la paire avant (`frontPair`), sinon les enceintes
    de placement les plus proches de −30° et +30° (à égalité, la première déclarée) ; 5.1 et 7.1 :
    `[0, 1]` ;
  - `downmixMatrix(layout)` → `Float64Array(2·N)` (gauche puis droite) : la paire à 1, l'axe (0°,
    180°) à √½ des deux côtés, toute autre enceinte à √½ de son côté, LFE omis ; sur 5.1,
    exactement ITU-R BS.775-3 tableau 2 (BS.775 ne définit pas le 7.1 : la règle du surround y
    est étendue) ; **aucune normalisation** (une scène pleine peut dépasser
    0 dBFS une fois repliée) ; une fonction pure, que la console n'emploie pas (ses sorties prennent
    le rendu stéréo parallèle) ;
  - `loudnessWeights(layout)` → poids BS.1770-6 (annexe 3, tableau 7) : 1,41 entre 60° et 120° d'azimut sous
    30° d'élévation, 1 ailleurs, 0 au LFE. À passer à `createLoudnessTap(ctx, from, weights)` ;
  - `matrixSettings(matrix, sampleRate)` → réglages de `matrix` résolus (défauts −6 dB, 12 ms,
    18 ms, 7 kHz) ; hors bornes : `SpatialError` `option` ;
  - `carriesDiffusion(layout)` → la disposition a-t-elle une paire avant (`frontPair`) ?
- **Console** : `createConsole(graph, { spatial: consolePlacement })` (cf `media/web`, Console).
  `meterChannels(bank, ctx, console.masterOutput, mode)` pose un vumètre par canal du mode
  (`readPeaks(out)`, `count`, `remove()`) ; le LFE reste vide ; à reposer après `listen()` —
  `masterOutput`, pas `master.output` : au casque, le master porte les 18 canaux du bus, et
  seule la sortie du décodeur est ce qu'on entend.

### Binaural — le casque (ADR média, D22)

- **Le rendu** : chaque voix est encodée en ambisonie d'ordre `AMBISONIC_ORDER` (3), au format
  AmbiX (ordre ACN, normalisation SN3D, sans phase de Condon-Shortley ; `sphericalHarmonics`) —
  16 gains, rien d'autre par source. Elle part sur un **bus casque** de `HEADPHONE_BUS_CHANNELS`
  (18) canaux : `HEADPHONE_DIRECT` (2) directs, une stéréo non placée (une `music` en balance,
  le solo), puis les 16 canaux ambisoniques. Un décodeur **fixe** rend les deux oreilles, une
  fois pour toutes les sources : `createBinauralDecoder(ctx, filtres)` → `IBinauralDecoder`
  (`input` : le bus, 18 canaux `discrete` ; `output` : 2 canaux ; `disconnect()`), un
  `ConvolverNode` par canal et par oreille. Toute la sphère : hauteur −90° … +90°.
  `busChannels(mode)` : les canaux des bus d'un mode (18 au casque, ceux de la sortie ailleurs).
- **Les filtres** : `IBinauralFilters` = `{ order: 1 | 2 | 3, sampleRate, left, right }`, (N + 1)²
  filtres par oreille, un par canal ACN, tous de même longueur. Ceux de la tête Neumann KU100
  (calculés depuis SADIE II, Apache 2.0, attribution et liens dans `NOTICE`, à citer aussi dans une application qui publie ce rendu) sont l'entrée
  `@nodefony/media/web/spatial/ku100` (`KU100`, 48 kHz, 15,3 Ko gzip) : à charger À LA DEMANDE,
  au premier passage au casque — `const { KU100 } = await import("@nodefony/media/web/spatial/ku100")`.
  Tout jeu de même forme la remplace : une autre tête, des HRTF mesurées sur l'auditeur. Un
  décodeur d'ordre plus bas ne lit que les premiers canaux du bus (l'encodeur reste d'ordre 3).
- **Les enceintes virtuelles** (D25) : `createVirtualSpeakers(ctx, filtres, disposition)` →
  `IVirtualSpeakers` (`input` : les N canaux de la disposition, `discrete` ; `output` : 2
  canaux ; `disconnect()`). Le mix d'une disposition d'enceintes rendu au casque : la matrice
  statique « canal → son enceinte dans le bus ambisonique » et le décodeur fixe, multipliés une
  fois — un `ConvolverNode` stéréo par enceinte de placement (5 en 5.1, 7 en 7.1), LFE omis,
  enceintes hautes sans filtre. C'est l'étage d'une sortie `binaural` de la console.
- `binauralFiltersAt(filtres, rate)` : le jeu à la fréquence du contexte (lui-même, ou sa copie
  rééchantillonnée, calculée une fois par jeu et par fréquence) ; le même retard à toute
  fréquence (0,02 dB au pire tiers d'octave à 44,1 et 96 kHz). Jeu mal formé : `SpatialError`
  `option`. `createBinauralDecoder` l'appelle.
- `createSpatializer(…, { decoder })` en mode `binaural` : avec `decoder`, la sortie est stéréo ;
  sans, elle est le bus casque (18 canaux), à décoder plus loin, une fois pour toutes (ce que
  fait la console).
- **Un casque, obligatoirement** : chaque oreille doit recevoir son seul canal. Sur des
  enceintes, chaque oreille entend les deux et l'effet disparaît (le son reste coloré).
- **Ce que le bus casque admet** : seul du linéaire identique sur tous les canaux (gain, fader,
  mute). Un compresseur ou un limiteur se pose APRÈS le décodeur (`DynamicsCompressorNode`
  plafonne d'ailleurs à 2 canaux). Le chemin ambisonique a 1,27 ms de retard de groupe, le
  chemin direct aucun : un même signal par les deux (un auxiliaire « sec » renvoyé avec sa voix
  placée) fait un peigne (≈ 394 Hz).

## `@nodefony/media/web/spatial/ui` — la fenêtre de placement (canvas 2D ; géométrie pure)

La lib fournit le **dessin** et les **gestes**, sans framework ; l'application fournit la fenêtre
(dialogue), le canvas, les curseurs et les champs numériques, et relie les intentions à sa console.

```ts
import type { ISourcePosition } from "@nodefony/media/web/spatial";
import {
  createPlacementController,
  type IPlacementController,
  type IPlacementPatch,
} from "@nodefony/media/web/spatial/ui";

interface IStripView {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly position: ISourcePosition;
}

function openPlacement(
  canvas: HTMLCanvasElement,
  distance: HTMLInputElement, // les curseurs de distance et de hauteur ; l'azimut : le canvas
  elevation: HTMLInputElement,
  strips: readonly IStripView[],
  selected: string, // l'identifiant de la tranche choisie
  place: (id: string, patch: IPlacementPatch) => void, // l'application relie : channel(id)?.place(patch)
): IPlacementController | null {
  const ui = createPlacementController(
    { canvas, distance, elevation },
    {
      mode: { mode: "speakers", layout: "7.1" },
      sources: strips.map((s) => ({
        id: s.id,
        name: s.name,
        color: s.color,
        position: s.position,
      })),
      selected,
      onPlace: place,
      onSelect: (id) => ui?.select(id), // ou change de tranche chez elle, puis select()
      // grabRadius: 40, snapDegrees: 5, // pointeur imprécis (télécommande gyroscopique)
      // speakerLabels: "name", // pavés : « Latéral droit » plutôt que « SR » (écran lu de loin)
    },
  );
  new ResizeObserver(() => ui?.resize()).observe(canvas); // et au changement de devicePixelRatio
  return ui;
}
// Boutons visibles (le double-clic n'est qu'un raccourci) : ui.front(), ui.undo()
// une place qui change ailleurs : ui.setPosition(id, position) — jamais setSources
// une table de touches à l'application : ui.step("azimuth", +1) (rond pointillé, undo)
// témoin de parole : ui.setActive(id, on) — au changement, pas par image
// sa navigation a le focus sur le palet : ui.showFocus(true) (rouge plein)
// fermeture : ui.dispose()
```

| Exports                                                                                                                                                                                                                      | Sert à                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `createPlacementController(elements, options)` → `IPlacementController \| null`                                                                                                                                              | attacher la fenêtre : gestes, clavier, ARIA ; `null` sans contexte 2D                                                 |
| `setMode`, `setSources(sources, selected)`, `setPosition(id, pos)`, `select(id)`, `resize()`, `setTheme`                                                                                                                     | tenir la fenêtre à jour (un refus de la console : reposer la vraie place par `setPosition`)                           |
| `front()`, `undo()`, `canUndo`, `selected`, `painter`, `dispose()`                                                                                                                                                           | devant ; annuler le geste (rond pointillé) ; retirer tous les écouteurs                                               |
| `step(axis, sign, size?)` → `boolean` ; `axis` : `"azimuth" \| "distance" \| "elevation"`, `sign` : `1 \| -1`, `size` : `"fine" \| "large"`                                                                                  | un pas demandé par l'application (sa table de touches) : `onPlace`, rond pointillé, `undo()`                          |
| `setActive(id, active)`, `showFocus(on)`                                                                                                                                                                                     | la source parle (deux anneaux) ; le palet choisi en focus sans `:focus-visible`                                       |
| `createPlacementPainter(canvas, { theme?, labels?, geometry?, maxPixelRatio?, speakerLabels? })` → `IPlacementPainter \| null`                                                                                               | le peintre seul : `resize()`, `setMode`, `setSources`, `setTheme`, `paint(frame)`, `ring`                             |
| `PLACEMENT_THEME`, `readPlacementTheme(el)`, `IPlacementTheme`                                                                                                                                                               | thème (`--media-place-active`, `--media-place-focus`, `--media-text`, police de l'élément)                            |
| `placementGeometry`, `pointOf`, `radiusOf`, `azimuthAt`, `distanceAt`, `nearestPoint`, `foldFront`, `groupPoints`                                                                                                            | conversions écran ↔ azimut et distance, proximité d'un palet, repli stéréo, groupes de palets (purs)                  |
| `IPlacementPoint`, `IPlacementPatch`, `IPlacementLimits`, `placementLimits`                                                                                                                                                  | un point (réutilisé), une demande partielle, les bornes de distance                                                   |
| `sliderKeyAction`, `stepSlider`, `PlacementAxis`, `PlacementSliderAction`                                                                                                                                                    | les curseurs ARIA, chacun à son axe (motif slider de l'APG) (purs)                                                    |
| `placementGrip`, `snapAzimuth`, `DEFAULT_PLACEMENT_GRIP`, `IPlacementGrip`                                                                                                                                                   | pointeurs imprécis : prise élargie, aimant d'azimut (purs, vérifiés)                                                  |
| `prepareSpeakerRing`, `ringPair`                                                                                                                                                                                             | la paire active (celle d'`activePair`), sans allocation                                                               |
| `DEFAULT_PLACEMENT_KEYMAP`, `placementKeyAction`, `stepPlacement`, `neighbourId`, `DEFAULT_PLACEMENT_STEPS`, `placementSteps`                                                                                                | clavier du palet : table touche → intention (remplaçable), pas vérifiés, tranche voisine (purs)                       |
| `PLACEMENT_LABELS_FR`, `placementText(pos, labels, pair?, layout?)`, `azimuthText`, `distanceText`, `elevationText`, `speakerName(s, labels, layout?)`, `speakerMark(s, labels, layout?)`, `crowdText(name, others, labels)` | textes en clair (« 30° à droite, 1,5 m »), noms des enceintes (phrase, pavé), palets confondus, libellés remplaçables |
| `arrangePlacement(preset, positions, options?)`                                                                                                                                                                              | « Ligne », « Arc », « Cercle » : les places de `layoutPreset`, hauteurs gardées                                       |

- **Intentions, jamais la console** : `onPlace(id, patch)` reçoit une demande partielle, comme
  `channel.place` ; pendant un glisser, c'est **le même objet**, réutilisé (le copier pour le
  garder). Le contrôleur montre tout de suite la place demandée.
- **Selon le mode** : casque (`binaural`), tout le cercle, l'éloignement donne la distance, hauteur
  −90° … +90° (toute la sphère, D22) ; enceintes, celles de la disposition, la paire active en blanc, LFE en pointillé,
  le palet **tourne** juste à l'extérieur du cercle (la distance passe par un champ), hauteur
  grisée et gardée ; stéréo, l'arc avant (un point derrière se replie à la même balance),
  hauteur grisée. Une `music` au casque reste en balance : l'application lui passe
  `{ mode: "stereo" }`.
- **Le pointeur d'abord** : glisser le palet (souris, trackpad — « tape puis glisse » compris —,
  doigt, stylet) ; il ne part qu'au-delà de 4 px (un clic ne le bouge pas), sans sauter sous le
  pointeur ; un pointeur à la fois. Survol (jamais au doigt) : halo sur le palet visé, curseur
  `grab` / `grabbing` / `pointer` (point pâle), une image seulement si la cible change ; il ne
  déplace rien. `hoverFocus: true` : le survol porte la tranche et le focus rouge (pavé de
  télécommande). Double-clic sur le palet choisi = `front()`.
- **Pointeurs imprécis** : `grabRadius` (px CSS) élargit la prise — seul le plus proche est pris ;
  `snapDegrees` aimante l'azimut du glisser (pas la distance, pas le clavier). Négatif ou non
  fini, comme un pas nul : `SpatialError` `option` à la création.
- **Clavier du palet** (le canvas, D14) : ←/→ azimut ±5° (Maj ±1°), ↑/↓ distance ±0,1 m, Page
  préc./suiv. hauteur ±5°, Origine devant. Une table d'application la remplace entière
  (`{ ArrowUp: "previous", ArrowDown: "next", Enter: "front", … }`). **Sur chaque curseur
  fourni** (`azimuth`, `distance`, `elevation`), les touches règlent CE curseur (APG) : ←/↓
  moins, →/↑ plus, Page grand pas (45°, 0,5 m, 15° : `largeAzimuth`…), Origine/Fin les bornes (direction sur un cercle : Origine devant, Fin derrière).
  Une touche sans effet, ou avec Ctrl/Alt/Cmd, n'est pas retenue. En stéréo, une source
  derrière est repliée sur l'avant avant le pas.
- **ARIA** : `role="slider"`, `tabindex="0"`, `aria-label` (s'il manque), `aria-valuemin/max/now`,
  `aria-valuetext` en clair (sur enceintes, avec la paire : « …, entre avant droit et latéral
  droit »), hauteur `aria-disabled` hors du casque ; sans tranche choisie, curseurs vidés et
  `aria-disabled` ; bornes de distance de `geometry` ; sans curseur de hauteur, au casque, la
  hauteur dans le texte. Mis à jour à chaque touche, à `setPosition` et à la FIN d'un glisser.
  Focus visible (`:focus-visible`) : le palet passe en rouge plein, bord blanc. Annoncer le
  changement de tranche revient à l'application.
- **Noms des tranches, par groupe** : un palet à moins d'un diamètre du premier palet d'un groupe
  (une scène multipiste non placée : onze au même endroit) en est (`groupPoints`, pur) — un
  groupe tient dans un palet, jamais une chaîne (une rangée serrée fait des paires).
  Chaque palet reste peint à SA place, la choisie dessus ; le groupe n'a qu'UN nom — celui de la
  tranche choisie si elle en est, sinon du premier — suivi de « +N » (les autres, préparés dans
  l'atlas), à la place d'un nom seul (de côté, au-dessus devant, au-dessous derrière), jamais
  coupé. Deux noms de groupes voisins qui se touchent : le second se pose une ligne au-delà,
  vers l'extérieur (une ligne et demie au plus, dans le canvas, jamais à travers la tête), sinon
  ils se chevauchent — un nom ne quitte jamais sa place. `aria-valuetext` le dit : « Basse et 10
  autres au même endroit, … » (libellés `crowd`, `crowdOne`, `crowdText`) ;
  `painter.crowd(frame, i)` compte les autres. Groupes et places des noms ne se recalculent que
  si une place, la choisie, la taille ou le mode change ; tableaux typés préparés à `setSources`.
- **Noms des enceintes** : `speakerLabels: "name"` écrit sur les pavés `speakerMarks` des
  libellés (« Avant gauche », « Surround droit » en 5.1, « Latéral droit » en 7.1, « Caisson »,
  enceintes hautes `TFL`…), `\n` passant à la ligne, un peu plus petit ; défaut `"code"`
  (« SR »). Clé `disposition/code` (`"5.1/SL"`) d'abord, pour une disposition NOMMÉE, puis le
  code, puis le code lui-même ; même règle pour `speakers` (`aria-valuetext` : « entre avant
  droit et surround droit » en 5.1). Un pavé reste entier dans le canvas.
- **La source parle** : `setActive(id, true)` pose deux anneaux à sa couleur sous les palets ;
  une image, ni décor ni vignettes repeints ; gardé par `setSources` (par `id`). À appeler au
  CHANGEMENT (témoin de parole `onChange`), jamais par image ; aucune animation (pas de boucle).
  Au peintre seul : `frame.active` (`Uint8Array`, 1 = parle).
- **Un geste**, pour le rond pointillé et `undo()` : un glisser entier ; `front()` (ou le
  double-clic) à lui seul ; une suite de touches ou de pas (`step`, palet, curseurs) sur la
  même tranche, chacun moins de `stepPauseMs` (1500 ms) après le précédent. Une pause plus
  longue, une autre tranche ou un glisser ouvrent un geste : sa place d'avant devient le rond
  pointillé. `stepPauseMs` négatif ou non fini : `SpatialError` `option`.
- **Focus montré par l'application** : `showFocus(true)` dessine le focus rouge du palet choisi
  même sans `:focus-visible` (sa propre navigation, une télécommande, a le focus sur lui) ;
  `false` par défaut : au pointeur, pas de rouge.
- **Coût** : décor et vignettes peints hors écran par changement (même taille et densité :
  rien ; vignettes refaites seulement si un nom, une couleur ou une initiale change ; un mode :
  le décor seul) ; une image sans texte ni objet créé ; noms jamais hors du canvas, tronqués
  par « … », copiés au pixel ; densité bornée à `maxPixelRatio` (2) ; un `requestAnimationFrame` au plus par changement (injectable : `requestFrame`,
  `cancelFrame`). Le canvas reçoit `touch-action: none`. Mesuré (Chrome sans écran, Mac,
  onze palets, 7.1, confondus ou en arc) : une image 0,017 à 0,027 ms, groupes compris (0,026
  à 0,030 ms avant les retouches, même banc) ; `setActive` et `showFocus` = une image.
- **Refus** : une disposition invalide lève `SpatialError` (D11) dans `setMode`, et rien ne change.

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/web/spatial`

| Export          | Nature    | Ce que c'est                                                                                                                                                                                           |
| --------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `IPeakSlot`     | interface | Un vumètre d'une banque de crêtes (structure de `IPeakReader`, sans en tirer le module).                                                                                                               |
| `rendersHeight` | fonction  | La disposition est-elle une couche horizontale qui fait le tour de l'auditeur (au moins trois enceintes de placement, toutes sous {@link HEIGHT_ELEVATION}, aucun arc de 180° ou plus sans enceinte) ? |

### `@nodefony/media/web/spatial/ui`

| Export                        | Nature    | Ce que c'est                                                                                           |
| ----------------------------- | --------- | ------------------------------------------------------------------------------------------------------ |
| `elevationActive`             | fonction  | La hauteur se règle-t-elle dans ce fond ?                                                              |
| `IPlacementControllerOptions` | interface | Ce que montre la fenêtre, et où partent ses intentions.                                                |
| `IPlacementElements`          | interface | Les éléments de l'application.                                                                         |
| `IPlacementFrame`             | interface | Une image. Les tableaux sont ceux de l'appelant, réutilisés, jamais copiés                             |
| `IPlacementGeometry`          | interface | La géométrie d'une fenêtre, en px CSS, calculée à chaque changement de taille ou de mode.              |
| `IPlacementGeometryOptions`   | interface | Réglages de la géométrie                                                                               |
| `IPlacementKeymap`            | interface | Table touche → intention.                                                                              |
| `IPlacementLabels`            | interface | Les libellés de la fenêtre, remplaçables (une autre langue, un autre usage).                           |
| `IPlacementPainterOptions`    | interface | Réglages du dessin ; tous facultatifs.                                                                 |
| `IPlacementSource`            | interface | Une tranche dans la fenêtre.                                                                           |
| `IPlacementSprite`            | interface | Ce que le peintre montre d'une tranche (sa place vient de l'image).                                    |
| `IPlacementSteps`             | interface | Les pas du clavier ; tous finis et strictement positifs (sinon `SpatialError` `option`).               |
| `ISpeakerRing`                | interface | Les enceintes de placement d'une disposition (ni LFE, ni hautes), triées par azimut, en tableaux typés |
| `PLACEMENT_MAX_DISTANCE`      | constante | La plus longue distance d'un geste par défaut, en m                                                    |
| `PLACEMENT_MAX_ELEVATION`     | constante | La hauteur la plus grande qu'on règle, en degrés                                                       |
| `PLACEMENT_MIN_DISTANCE`      | constante | Bornes de distance par défaut d'un geste, en m.                                                        |
| `PLACEMENT_MIN_ELEVATION`     | constante | Bornes de la hauteur réglable                                                                          |
| `PlacementAction`             | type      | Ce qu'une touche demande.                                                                              |
| `PlacementBackdrop`           | type      | Le fond de la fenêtre                                                                                  |
