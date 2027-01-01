# API — `@nodefony/media/switcher`

> isomorphe (ECMAScript seul). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

## `@nodefony/media/switcher` — le mélangeur d'images, son état (isomorphe)

L'état d'une régie, sans une image (ADR média, D16) : ni DOM, ni horloge — chaque geste reçoit `now` (s, une horloge
monotone de l'appelant ; dans la console, celle du contexte audio). Le compositeur le LIT,
l'interface le pilote, un serveur peut le tenir (témoins, télécommande).

```ts
import { Switcher } from "@nodefony/media/switcher";

// `now` : le temps de régie, en secondes (`mixer.now()`, ou l'horloge du test).
function demo(now: number): number {
  const sw = new Switcher({ transition: "mix", durationS: 1 });
  sw.add("tv", now); // la première à l'antenne
  sw.add("cam", now); // la seconde en PRÊT
  sw.setLever(0.5, now); // la T-bar à mi-course : les deux à l'antenne
  sw.auto(now); // finit seule à la durée réglée
  sw.tick(now); // à chaque image du compositeur
  return sw.afvGain("tv"); // le son qui suit l'image, à puissance constante
}
```

| Export                                                                                                     | Ce que c'est                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Switcher({ transition?, durationS? })`                                                                    | `add`, `remove`, `setPreview`, `setLayers(calques)` (la liste remplace la précédente ; `null`, ou la raison du refus — « Les calques », plus bas), `compose(id, calques, now)` (« Les compositions », plus bas), `cut`, `cutTo`, `auto`, `setLever(0…1)`, `fadeToBlack`, `tick` (un `setLever` qui ne déplace rien n'est pas un geste : rien n'est désarmé) ; gestes datés : `arm(nom, "cut" \| "auto", at, { to?, end? })`, `disarm(nom \| null, now)`, `armed`, `rebase(ds)` ; `program`, `preview`, `transitioning`, `moving` (AUTO ou noir en route : redessiner), `autoSince`, `state`, `share(id)`, `afvGain(id)`, `tally(id)` ; `onChange`, `onTake`, `onArmedEnd` |
| `ISwitcherState`                                                                                           | `program`, `preview`, `position` (0…1), `lever` (0 haut … 1 bas), `direction`, `transition`, `durationS`, `auto`, `scenes` (les compositions, par nom), `autoFrom` et `autoSince` (le départ de l'AUTO, NaN sans AUTO), `black`, `toBlack`, `blackFrom` et `blackSince` (le dernier départ du noir), `programSince`, `armed` (les gestes armés, par départ)                                                                                                                                                                                                                                                                                                               |
| `shareIn`, `afvGainIn`, `tallyIn` (état) ; `positionAt`, `blackAt`, `shareAt`, `afvGainAt` (état, instant) | des fonctions de l'état seul (`switcher/view.ts`) : une page qui lit l'état reçu de son Worker ne charge pas la classe. Les secondes disent la position, le noir et le gain du son qui suit à TOUT instant, depuis les départs de l'état — le calcul même du `Switcher` à chaque image (ADR D18, F7)                                                                                                                                                                                                                                                                                                                                                                      |
| `IArmed`, `IArmedEnd`, `ARMED_MAX` (8)                                                                     | un geste armé `{ name, gesture, to, atS, endS }` (`endS` NaN : calé sur son départ) ; sa fin `{ armed, outcome, atS }`, `outcome` `fired` \| `disarmed` \| `overridden` \| `void`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `TransitionKind`, `Tally`, `ITake`                                                                         | `mix` \| `dip` \| `wipe` ; `program` \| `preview` \| `null` ; `{ from, to, atS, by }` (`atS` : l'instant de la coupe, la FIN d'une transition)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `afvDefault(kind)`                                                                                         | le son suit l'image par défaut : `broadcast` oui, `voice` et `music` non (un défaut, réglable par tranche)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `Director({ speakS?, minShotS?, pauseS?, wide? })`                                                         | la régie auto : `voice(id, parle, now)`, `forget`, `manual(now)`, `decide(vue, now)` → `IDirectorDecision` (`reason`, `preview`, `take`, `speakers`, `waitS`) ; une décision, jamais un geste                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Watchdog({ stallS?, blackS? })`                                                                           | le secours : `watch`, `unwatch`, `frame(id, now, noire?)`, `fault(id, now)` → `stalled` \| `black` \| `null`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

- **Le levier** : tiré au bout, PRÊT et ANTENNE s'échangent et il RESTE au bout ; la suivante se
  tire dans l'autre sens (`direction`). Ramené à son départ, la transition est abandonnée. Un CUT
  ne le bouge pas.
- **Les témoins** : pendant une transition, les DEUX sources sont `program` (les deux sont vues) ;
  une source vue dans un calque aussi.
- **Les calques** (`ILayer[]`, du dessous vers le dessus, posés sur l'antenne et sous le fondu au
  noir) : `{ id, source, rect, crop?, fit?, align?, opacity, yields? }`. `rect` et `crop` en part de
  l'image, 0 … 1, l'origine en HAUT à gauche ; `source: null` : du noir, le fond d'une composition ;
  `fit` : `contain` (entière, sans bandes) ou `cover` (coupée) ; `align` : où elle se tient dans sa
  place. La même source peut être sur deux calques. Ils survivent à un autre PRÊT et à une coupe ;
  un calque part avec sa source, ou, avec `yields`, quand elle passe plein écran. Son son qui suit
  l'image reste coupé : le son est celui de l'image principale.
- **Les préréglages** : `cornerLayer(source, "tl" | "tr" | "bl" | "br", taille)` (l'incrustation),
  `gridLayers(sources, fit?)` (deux : côte à côte ; quatre : 2 × 2 ; neuf : 3 × 3), des fonctions
  pures à passer à `setLayers`. `layersRefusal(calques, connue, antenne)` rend la raison d'un refus
  (`LayersRefusal`) : `count` (plus de `LAYERS_MAX`, 17), `id`, `source`, `on-air`, `rect`, `crop`,
  `align`, `opacity` ; une liste refusée ne change rien.
- **Les compositions** : `compose(id, calques, now)` fait d'une liste de calques une SOURCE — en
  PRÊT, coupée, fondue, armée comme une autre (`mixer.compose(id, calques)`, sans l'instant).
  Redonner le même `id` remplace ses calques aussitôt, même à l'antenne : pour passer d'une
  disposition à l'autre par une transition, composer la seconde sous un AUTRE nom, puis AUTO.
  `null` la retire. Une source qui part laisse sa case noire. Refus : ceux des calques, et `id`
  pour un nom vide ou celui d'une source ; une composition dans une autre est refusée (`source`).
  Le son qui suit l'image est celui de la PREMIÈRE case remplie.
- **Les dispositions** : `layoutLayers(genre, sources, options?)` rend ces calques, sur un fond noir
  (`null` : une case vide, qui garde sa place) ; `layoutCells(genre, nombre, options?)`, les seuls
  rectangles. `genre` : `side` (côte à côte), `grid` (2 × 2 pour quatre), `main` (une grande à
  gauche, les autres en colonne), `corner` (une plein cadre, les autres dans un coin). Options :
  `fit`, `margin`, `gap` (part de la largeur, le même à l'œil en hauteur), `aspect` (celui de la
  sortie, 16/9), `corner`, `size`. `SAFE_AREA` : l'action à 3,5 % de chaque bord, le texte à 5 %
  (UER R 95 v1.1, note 5) ; `corner` prend l'action par défaut, les autres vont au bord.

  ```ts
  import { layoutLayers } from "@nodefony/media/switcher";
  import type { IMixer } from "@nodefony/media/web/mixer";

  function showFour(mixer: IMixer): void {
    mixer.compose("four", layoutLayers("grid", ["tv", "cam", "screen", null]));
    mixer.setPreview("four");
    mixer.auto();
  }
  ```

- **Une transition à soi** : `mixer.addTransition(nom, { glsl, shares })`, puis
  `setTransition(nom)`. `glsl` (GLSL ES 1.00) :
  `vec3 blend(vec3 a, vec3 b, vec2 uv, float p)` — `a` la sortante, `b` l'entrante, `uv` l'origine en
  HAUT à gauche, `p` l'avancement, `size` la taille de la sortie en pixels. `shares` : des points
  `[avancement, part de la sortante, part de l'entrante]`, de `[0, 1, 0]` à `[1, 0, 1]` — le son qui
  suit l'image les suit. Compilée à l'ajout, sur la vraie carte : refusée, `MixerError`
  `transition`, le détail en `cause`, l'antenne intacte. Sans image (`Switcher` seul) :
  `define(nom, shares)`. L'état porte `transition` (le nom) et `shares`.
- **Les parts** : fondu et volet linéaires (1 − p, p) ; passage par le noir en deux moitiés.
  `afvGain` : sin / cos de la part (−3 dB chacune à mi-fondu, niveau perçu constant pour deux
  sources sans rapport), puis le fondu au noir.
- **Une source qui part** : à l'antenne, le noir la remplace — rien ne monte tout seul.
- **Les gestes datés** (ADR D18) : `arm(nom, geste, at, { to, end })` arme une coupe ou un AUTO
  qui part seul au premier `tick(now)` où `now ≥ at` — la coupe tombe sur cette image, l'AUTO
  compte sa position depuis `at` (juste dès la première image, même vue en retard). Un état
  distinct d'un AUTO qui joue : rien n'est bloqué en attendant. La cible (`to`, la PRÊTE par
  défaut) est fixée à l'armement : changer le PRÊT ne la change pas. `end` : `at` est la FIN
  (la sortie calée) — une autre durée d'AUTO déplace le départ, jamais la fin. Un nom déjà
  armé est remplacé ; 8 au plus. Une coupe, un AUTO, le levier à la main désarment tout
  (`overridden`) ; le fondu au noir et le PRÊT, non. Sans objet à l'échéance (source retirée
  ou à l'antenne, un AUTO déjà en cours) : `void`. Un AUTO parti est une transition dès son
  instant, même à la position 0 : PRÊT refusé, une coupe le finit. « Atteint » s'entend à
  `INSTANT_EPS` près (0,1 ms, exporté) : un instant né d'un compte d'échantillons ne manque
  pas sa case d'un arrondi ; la fin d'un AUTO aussi.
- **Défauts** (réglables) : une voix compte après 1 s, un plan tient 3 s, un geste suspend la régie
  auto 10 s ; figée après 2 s sans image nouvelle, noire après 5 s. Seules les sources
  surveillées comptent (un canvas immobile n'est pas en défaut).

### Le son suit l'image (AFV) : le mélangeur mène la tranche

Le mélangeur d'images calcule le gain (`afvGain(id)`), la console le porte (`channel.afv(gain)`).
La lib ne sait pas QUELLE tranche suit QUELLE image : l'application le dit, par le même `id`
pour la tranche et l'image. `followImage` (`@nodefony/media/web/mixer`) fait la liaison : à
chaque état, chaque tranche qui suit reçoit son gain, et seulement s'il a changé. Avec une
horloge du son (`clock` : `createRegie(ctx)` de `@nodefony/media/web/clock`), un AUTO et un fondu
au noir — à la main ou armés — sont **posés d'avance** en une courbe (`afvCurve`) : le son
bascule à l'échantillon, avec l'image (ADR D18, F7).

```ts
import { afvDefault } from "@nodefony/media/switcher";
import type { IConsole } from "@nodefony/media/web";
import type { IRegie } from "@nodefony/media/web/clock";
import {
  followImage,
  type IFollowImage,
  type IMixer,
} from "@nodefony/media/web/mixer";

// Par tranche à image : suit-elle l'image ? Un défaut par type, réglable (ADR D16).
function follow(mixer: IMixer, desk: IConsole, regie: IRegie): IFollowImage {
  const afv = followImage(mixer, (id) => desk.channel(id), [
    ["tv", afvDefault("broadcast")],
    ["cam", afvDefault("voice")],
  ]);
  afv.set("cam", true); // la webcam suit aussi
  afv.set("tv", false); // ne plus suivre : le son revient (afv(1)), le fader ne bouge pas
  afv.forget("cam"); // image retirée : sa tranche retrouve son son si elle suivait

  // Programmé : le temps de régie et son contexte ; recalé quand la régie change d'état.
  afv.clock(regie);
  regie.onState(() => afv.resync());
  return afv; // mélangeur fermé : afv.stop(), chaque tranche menée retrouve son son
}
```

`followImage(mixer, channel, initial?, clock?)` ne demande au mélangeur que `state`,
`now()` et `on("state")` (`IFollowSource`), et à la tranche que `afv(gain, at?)` et, pour le
programmé, `afvCurve(values, at, durationS)` (`IFollowTarget`) ; à l'horloge, `context` et
`offsetS` (régie − contexte ; NaN en roue libre : la courbe se pose sur un décalage pris à
l'instant, `mixer.now() − currentTime`) — `IRegie` l'est. Sans horloge, ou pour une tranche
sans `afvCurve`, par messages : le gain à l'instant, relu toutes les 40 ms
(`AFV_MESSAGE_MS`) tant qu'un AUTO ou un fondu au noir dure. `channel(id)` peut rendre `null`
(pas de tranche : rien n'est appelé).

L'état n'est PAS émis à chaque image : un AUTO, un fondu au noir disent leur départ et leur
fin (deux états par geste, ADR D18 critère 7). `state.position` et `state.black` sont ceux
de l'instant de l'état ; maintenant : `positionAt(mixer.state, mixer.now())`,
`blackAt(…)` — `mixer.tally`, `share`, `afvGain` lisent déjà à `now()`. Une animation
de page (levier, voyants) se fait en CSS à partir de l'état reçu, pas à chaque image.

- **Le gain** : 1 à l'antenne, 0 hors antenne ; pendant une transition, sin / cos de la part
  (−3 dB chacune à mi-fondu, niveau perçu constant) ; le fondu au noir y est compris. Une image
  retirée du mélangeur donne 0 : sa tranche se tait si elle suit.
- **Le défaut** : `afvDefault(kind)` — `broadcast` suit (une chaîne, un fichier : image et son
  vont ensemble) ; `voice` et `music` non (on entend qui parle quelle que soit l'image ; le fond
  reste). Un défaut, jamais une règle : chaque tranche se règle. Une tranche sans image (son seul)
  ne suit rien : ne pas l'appeler.
- **Ce qui ne bouge pas** : le fader (sa position reste celle de l'opérateur). L'AFV a son gain à
  lui, entre le fader et le mute, BRANCHÉ seulement hors du repos (≠ 1) : une tranche à l'antenne
  ou qui ne suit pas n'en paie pas le nœud ; sur la banque WebAssembly, c'est le gain de sortie de
  l'emplacement (aucun nœud). Le **mute l'emporte** : un gain à part, le produit des deux.
- **Le programmé** (`createAfv`, `AFV_POINTS` = 65, `afvLead`) : une seule recette de pose —
  `cancelScheduledValues(0)`, `setValueAtTime(computed, now)`, puis la courbe ou la
  rampe ; jamais de courbe dans le passé (avance `max(20 ms, baseLatency + 256/sr)`). Un geste
  armé est posé 2 s avant son départ (`AFV_HORIZON_S`), pas avant. Limites : une coupe armée qui
  tombe pendant un mouvement n'est pas posée d'avance (l'état de son départ la fait) ; une
  courbe interrompue en route laisse une marche d'au plus pente × avance / 2 (≈ 0,8 % sur un
  AUTO d'une seconde).
- **Ce qui le suit** : tout ce qui part de la sortie de la tranche — le mix, les envois post-fader,
  les mix-minus. **Ce qui l'ignore** : les écoutes PFL et AFL et les envois pré-fader (un retour de
  scène ne se coupe pas quand la caméra change de plan), comme sur une console dont le fader est
  commandé par le mélangeur vidéo ; le mute, lui, ferme toujours un envoi pré-fader.
- **Permis au programme protégé** (`broadcast`, `locked`) : une décision d'antenne, pas un
  traitement.
- **Sans clic** : chaque appel est une rampe (`RAMP_TAU_S`) ; 25 appels par seconde pendant une
  transition suivent la course — mesuré au rendu réel (`tests/clientMediaRender.test.ts`).
  N'appeler que si la valeur change : hors transition, l'état ne bouge pas et rien ne part au fil
  audio.
- **Le fil** : `mixer.on("state")` arrive dans la page ; aucune boucle à tenir (pas de
  `requestAnimationFrame`), donc rien ne tourne quand rien ne change. Preuves :
  `tests/clientMediaFollowImage.test.ts`.

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/switcher`

| Export             | Nature    | Ce que c'est                                                                                                                |
| ------------------ | --------- | --------------------------------------------------------------------------------------------------------------------------- |
| `ArmedOutcome`     | type      | Comment un geste armé finit                                                                                                 |
| `DatedGesture`     | type      | Un geste daté (ADR D18)                                                                                                     |
| `DirectorReason`   | type      | Pourquoi la régie auto propose, attend ou se tait.                                                                          |
| `Fault`            | type      | Le défaut d'une source                                                                                                      |
| `IArmOptions`      | interface | Vers où, et calé sur quoi.                                                                                                  |
| `IDirectorOptions` | interface | La régie auto : couper sur la personne qui parle (ADR D16, maquette `regie-tv.html`).                                       |
| `IDirectorView`    | interface | Ce que la régie auto voit de l'antenne.                                                                                     |
| `ILayoutOptions`   | interface | Réglages d'une disposition                                                                                                  |
| `IRect`            | interface | Un rectangle en part d'une image, 0 …                                                                                       |
| `ISwitcherMotion`  | type      | Ce qu'il faut lire pour dire la position et le noir à TOUT instant, sans attendre l'état suivant (ADR D18, F7)              |
| `ISwitcherOptions` | interface | Réglages d'un {@link Switcher}                                                                                              |
| `ISwitcherView`    | type      | Ce qu'il faut lire pour la part, le gain et le témoin d'une source                                                          |
| `ITransitionSpec`  | interface | Une transition à soi.                                                                                                       |
| `IWatchdogOptions` | interface | Le secours : une image qui cale ou reste noire à l'antenne (ADR D16                                                         |
| `LayerCorner`      | type      | Le coin d'une incrustation                                                                                                  |
| `LayoutKind`       | type      | Côte à côte, une grille (2 × 2 pour quatre), une grande et des petites à droite, une petite dans un coin d'une plein cadre. |
| `TRANSITIONS`      | constante | Les transitions livrées                                                                                                     |
| `TransitionShares` | type      | Les parts d'une transition, en points à relier                                                                              |
