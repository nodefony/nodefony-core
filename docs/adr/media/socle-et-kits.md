---
title: "Le socle et les kits — proposition"
lang: fr
publish: false
tags: [media, design]
---

# Le socle et les kits — proposition

**Statut : À RÉÉCRIRE (2026-12-30), rien n'est codé.** L'auteur a REFUSÉ les kits en paquets npm
séparés et le second dépôt (§ 2, § 4, une partie du § 7) : la lib entière va dans `@nodefony/media`,
et c'est une **application générée** qui y ajoute ses sources, dans son propre code. Validé : le module
à part, le statut expérimental. Restent utiles, non validés : les contrats du § 3 (ouverts à
l'application au lieu d'un kit), l'épreuve de la visio (§ 5).

**Demandé par l'auteur le 2026-12-30** : la lib média sort du client `nodefony` et devient un module,
`@nodefony/media` ; la 10.1 l'attend ; le travail média ne doit jamais attendre une version de
Nodefony ; la cible est une régie complète, et la visio est un vrai objectif.

## 1. Le problème

- Les paquets du framework partagent **une seule version, publiée d'un seul lot** (guide de
  compatibilité du core, « Les paquets partagent une seule version »). Un correctif média dans le
  core attend donc le lot suivant.
- Un paquet **stable** ne casse son API qu'à une version majeure, et la majeure de l'un est celle de
  tous. Un paquet déclaré **expérimental** (`nodefony.stability`) peut, lui, changer dans une
  version mineure ; il passe stable en mineure, et n'en revient pas dans la série.
- La lib fait 52 600 lignes, le client du core 22 100. **Un seul fichier** de la lib importe
  `nodefony/client` (`web/nodefony/MediaService.ts`, 106 lignes).

## 2. La décision proposée

1. **Un socle, `@nodefony/media`, dans le core** : les contrats, et l'endroit où un kit se déclare.
   Livré en 10.1, **expérimental**.
2. **Des kits, hors du core**, dans un seul dépôt média : chacun sa version, publié quand il est prêt.
3. **La règle de tri** : entre dans le socle ce que DEUX kits doivent partager pour se comprendre.
   Tout le reste est dans un kit. Dans le doute, dans un kit : ajouter au socle est facile, en
   retirer ne l'est pas.

| Où                          | Contenu                                                                                                                                      |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Socle** `@nodefony/media` | types des contrats (§ 3), politique `broadcast` / `music` / `voice`, codes de refus, `defineKit` et `composeKits`, le service client `media` |
| Kit **régie**               | console, mélangeur d'images, sorties, écrans, horloge, mires, enregistreur                                                                   |
| Kit **lecteur**             | lecteur vidéo, HLS, fichiers, sous-titres                                                                                                    |
| Kit **spatial**             | binaural, enceintes, hauteur                                                                                                                 |
| Kit **formats**             | MP4, MPEG-TS, H.264, HLS : calcul pur, utilisé par les autres et par le serveur                                                              |
| Kit **flux serveur**        | l'assistant et le relais HLS ; ffmpeg ensuite (§ 6)                                                                                          |
| Kit **visio**               | participants, retours N-1, côté navigateur (§ 5)                                                                                             |

Un kit peut dépendre d'un autre (la régie, des formats). Un kit d'un tiers — un boîtier, un filtre —
ne dépend que du socle.

## 3. Ce qu'un kit peut apporter

```ts
/** Un kit est un OBJET, donné à la main : rien ne se déclare à l'import. */
export interface IMediaKit {
  readonly name: string;
  /** La version du contrat qu'il suit : `composeKits` refuse un kit d'un autre contrat. */
  readonly contract: 1;
  readonly sources?: SourceDrivers;
  readonly inserts?: Readonly<Record<string, IAnyInsertDriver>>;
  readonly transitions?: Readonly<Record<string, ITransitionSpec>>;
  readonly outputs?: Readonly<Record<string, IAnyOutputDriver>>;
}
```

L'application choisit : `composeKits(regie, visio, monBoitier)`. Deux kits qui portent le même nom de
type sont **refusés**, jamais départagés en silence.

**Pourquoi pas un enregistrement global à l'import** : l'ordre des imports déciderait, le code inutilisé
ne pourrait plus être retiré du bundle, et TypeScript perdrait les types de chaque source.

### 3.1 Une source — existe déjà

**`onOffers` : FAIT le 2026-12-30.** Il dit seulement que la liste a changé ; on la redemande. Le micro
et la caméra s'en servent (`devicechange`), et l'écran de choix se met à jour seul.

`ISourceDriver<Ask, Live>` (D26), éprouvé par sept types. À reprendre tel quel, avec **un trou à
combler** : `offers()` rend une liste une fois. En visio, des participants arrivent et partent seuls :
il faut `onOffers(run)`, facultatif.

### 3.2 Un insert audio

**FAIT le 2026-12-30** : `console.inserts(id)`, fichier `web/console/inserts.ts` ; le contrat
`IInsertDriver` s'y lit, l'emploi est dans `skill/references/api.md`. Ce qui diffère de la
proposition, et pourquoi :

- **La place, sur une tranche** : après l'égaliseur, avant la balance, donc avant le fader, l'écoute
  PFL et les envois pré-fader. **Sur un bus ou le master : après le fader**, avant le mute — un
  limiteur doit borner ce qui sort vraiment.
- **`open` reçoit une place** (`channels`, `bed`) et non le seul contexte : le même insert s'ouvre en
  stéréo, en 7.1, ou sur un champ ambisonique. Il est **rouvert** quand l'écoute change de format.
- **`add` est asynchrone** et appelle lui-même `prepare` ; `tune` reçoit les réglages complets.
- **Rien n'est créé avant le premier insert**, et un insert contourné est débranché après son fondu :
  il ne coûte plus rien.
- **S'il tombe**, le son direct revient. Le bloc perdu à l'instant de la panne ne s'évite pas.
- **Refusé sur `broadcast`** (D3).
- **Le retard est RATTRAPÉ** (ci-dessous). La première décision, « dit, pas compensé », est
  abandonnée.

Prouvé en temps réel (banc `inserts`, Chrome 159 et Firefox 162) : pose, contournement, déplacement,
retrait, bascules toutes les 35 ms, aucune marche audible ; autant de fermetures que d'ouvertures. Le
banc a trouvé un défaut plus ancien des rampes dans Firefox (`LATE_ORDER_S`, `web/engine/Ramp.ts`).

#### Le retard des inserts est rattrapé (décidé le 2026-12-31, demande de l'auteur)

**Pourquoi avoir changé.** Un son mélangé à lui-même 5,2 ms plus tard (une tranche qui va au master
et à un sous-groupe limité) se creuse tous les 193 Hz : un effet de peigne, qu'aucun réglage de
l'application ne peut ôter. Les deux objections d'hier ont chacune leur réponse : l'image suit
(`delays.at`), et l'animateur qui s'écoute reste sans retard (`setLive`).

**La règle** (`web/console/align.ts`) : le retard se calcule par chemin, pas en un chiffre global. Un
point de somme (sous-groupe, auxiliaire, N-1, bus de solo, master) attend le plus en retard de ce
qui y entre ; chaque câble ne retient que ce qui lui manque. Un câble qui n'a rien à attendre n'a
aucun nœud ; tant que rien ne retarde, il n'y en a aucun nulle part, et le code n'est pas chargé.

**Un insert contourné ou tombé garde son retard** : son direct passe par une ligne de même durée.
Comparer avec et sans ne déplace personne, et le fondu entre les deux est aligné.

**Passer d'un retard à l'autre**, de 0 à 249 échantillons, deux chemins sommés (hors ligne, 48 kHz ;
le clic est la dérivée seconde rapportée à celle du son, seuil 1,44, D5) :

| Façon                                  | Pire creux                           | Clic (le plus fort) |
| -------------------------------------- | ------------------------------------ | ------------------- |
| fondu croisé, τ 10 ms                  | −11,4 dB, 20 ms sous −3 dB           | × 25,9              |
| fondu croisé, τ 30 ms                  | −20,6 dB, 53 ms                      | × 9,3               |
| fondu court, 20 ms                     | −10,4 dB                             | × 13,4              |
| couper, changer, rouvrir               | −64 dB, environ 90 ms de trou        | × 13,4              |
| **glisser ensemble, 3 ms par seconde** | −0,2 dB sous 4 kHz, −3,2 dB à 15 kHz | **× 1,02**          |

**Choix : glisser.** Toutes les lignes partent et arrivent au même instant, en ligne droite. La
somme de deux droites est une droite : des chemins alignés au départ et à l'arrivée le restent à
chaque instant, donc aucun peigne. Prix : la hauteur bouge de 0,3 % (5 centièmes de demi-ton) le
temps du glissement, 1,7 s pour un limiteur ; l'aigu baisse un peu pendant ce temps (l'interpolation
de la ligne à retard). Que personne ne l'entende n'est pas vérifié à l'oreille.

**Borne : 100 ms** par chemin (`INSERT_DELAY_MAX_S`), moins que les 125 ms où un son en retard se
remarque (UIT-R BT.1359-1, seuil de détection). Au-delà, la pose est refusée : `MediaGraphError`,
`delay`.

**Prouvé.** Hors ligne : alignement exact à l'échantillon sur 24 consoles tirées au hasard
(sous-groupes, auxiliaires, envois pré et post, N-1, retours) ; deux chemins opposés s'annulent à
−104,9 dB (limiteur sur la tranche ou le groupe) et −180 dB (sur le master), et à −99,5 dB pendant
qu'on pose, contourne, déplace et retire. En temps réel dans Chrome : −81 dB au pire, clic × 1,009 ;
vers le 5.1 et le casque et retour, l'annulation tient ; 200 changements, aucune ligne oubliée. Le
coût de l'attente pour 32 tranches, par seconde de son : −3, +17 et +48 ms sur trois passages, le dernier sur une machine très chargée ; il est donc mal connu. Safari et Firefox ne sont pas
essayés.

**Limites** (détail dans `skill/references/pieges.md`) : une direct mêlée à un sous-groupe attend
avec lui ; un câble posé vers un point plus en retard sonne tout de suite, et les autres le rejoignent
en glissant ; la commande d'une atténuation (ducking) n'est pas alignée ; dans Chrome, un câble
échangé peut, rarement, sonner double le temps d'un bloc.

**Limites des inserts** : un jumeau stéréo ouvert après coup commence au son direct, puis passe au traité ; une
fabrique de tranches qui n'a pas `insertAt` refuse (`unsupported`). Safari 27.2 : banc `inserts` 4 sur 4 le 2026-12-31.

### 3.3 Des calques d'image — à la place de l'incrustation

**FAIT le 2026-12-30** (`media/switcher/layers.ts`, ADR `0034-media-contrat.md`, D16). Le code ajoute à
l'ébauche `source: null` (un fond noir), `fit`, `align` et `yields`.

```ts
export interface ILayer {
  readonly id: string;
  readonly source: string;
  /** En part de l'image de sortie, 0 … 1. */
  readonly rect: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
  /** Ce qu'on garde de la source ; absent : tout. */
  readonly crop?: ILayer["rect"];
  readonly opacity: number;
}
```

- `state.inset` (une source, quatre coins) devient `state.layers` (une liste ordonnée). Le bouton
  INCRUSTER, le côte à côte et le 2 × 2 deviennent des **préréglages** qui produisent des calques.
- **Les dispositions, FAIT le 2026-12-31** (`media/switcher/layouts.ts`) : `layoutLayers` range N
  sources côte à côte, en 2 × 2, une grande et des petites, ou dans un coin ; `compose` en fait une
  source du mélangeur (D16 : « la mosaïque est une source »), qui passe donc par les transitions
  existantes. Marges : UER R 95.
- Une même source peut être sur deux calques.
- **Combien de calques vivants** n'est pas une promesse du contrat : c'est une limite mesurée, rendue
  par un refus codé.
- **Le mur d'images** n'est pas un calque : c'est un `crop` sur une SORTIE. À prévoir dans le contrat
  des sorties, à coder plus tard.

### 3.4 Une transition — à ouvrir

**FAIT le 2026-12-30** (`media/switcher/transitions.ts`, `IMixer.addTransition`). Deux écarts avec
l'ébauche : les parts disent la sortante ET l'entrante (un passage par le noir ne tombe pas sur
« 1 moins l'autre »), et pas de `label` — le nom affiché est l'affaire de l'écran. Les trois
transitions livrées passent par le même chemin que celle d'une application.

Les trois transitions sont écrites en dur à deux endroits qui doivent dire la même chose : le dessin
(`gl.ts`) et la part de chaque image, dont dépend le son qui suit l'image (`view.ts`, `shareOf`).

**Contrainte découverte** : le mélangeur tourne dans un Worker, où une fonction ne se transmet pas. Une
transition de kit est donc une **donnée** :

```ts
export interface ITransitionSpec {
  readonly label: string;
  /** Corps GLSL ES 1.00 : `vec3 blend(vec3 a, vec3 b, vec2 uv, float p)`. */
  readonly glsl: string;
  /** La part de l'entrante selon l'avancement, points à relier : le son la suit. */
  readonly share: readonly (readonly [position: number, share: number])[];
}
```

Un GLSL refusé par la carte graphique est un refus codé à l'ajout, jamais une antenne noire.

### 3.5 Une sortie

**FAIT le 2026-12-30** : `loadDelivery()`, fichier `web/engine/delivery.ts` ; l'emploi est dans
`skill/references/api.md`. Un pilote (`IDeliveryDriver`) reçoit une piste de son et une piste d'image,
et sait seulement **ouvrir** une liaison et la **fermer**. La lib fait le reste, le même pour tous.

- **Pas une troisième destination de la console** : le son vient d'une sortie `stream` (D25), déjà
  capable de tout (format, retard, fader, mesure) ; l'image, du mélangeur. La diffusion prend les deux
  pistes, d'où qu'elles viennent. La console n'apprend rien du réseau.
- **Jamais deux liaisons à la fois** : la suivante attend que la précédente soit rendue, même
  abandonnée en pleine ouverture. Une fermeture qui ne finit pas est attendue 5 s au plus.
- **La reprise est à l'application** (`retry`) ; par défaut 1, 2, 4… puis 30 s, sans fin. Une piste
  finie ne repart jamais : la diffusion s'arrête et le dit, sans réessayer pour rien.
- **Les pistes restent à l'application** : personne d'autre ne les arrête.

Prouvé : 300 gestes au hasard sans deux liaisons ni oubli ; dans Chrome, un direct WebRTC local (coupé,
réparé, image remplacée sans refaire la liaison) et un enregistreur distant (aucun morceau perdu à la
fermeture). **Limites** : Safari et Firefox ne sont pas essayés ; aucun pilote prêt n'est livré, la
diffusion vers un serveur est l'affaire d'un kit.

## 4. Les versions

- Un kit déclare `@nodefony/media` en `peerDependency`. Tant que le socle est expérimental : `~10.1.0`,
  puisqu'une mineure peut casser. Une fois stable : `^10.x`.
- `contract` est le filet à l'exécution : un kit construit pour un autre contrat est refusé avec un
  message clair, pas une panne plus loin.
- Une seule copie du socle par page. Les erreurs se reconnaissent par leur nom, pas par
  `instanceof` : c'est déjà la règle (`isSourceError`).
- **Le socle passe stable** quand au moins deux kits écrits pour lui, dont la régie et la visio,
  tiennent sans l'avoir modifié pendant une version mineure.

## 5. L'épreuve : la visio rentre-t-elle ?

| Besoin                                                  | Dans le contrat                                                      | État                                              |
| ------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------- |
| un participant = son + image                            | une source, par une piste (`ISourceHost.input`)                      | existe                                            |
| il arrive et part seul                                  | `onOffers`                                                           | **à ajouter** (§ 3.1)                             |
| il n'entend pas sa propre voix (N-1)                    | `createMixMinus` de la console (coût en N² : N × (N − 1) envois)     | existe                                            |
| ce qu'on lui envoie                                     | une sortie `stream`                                                  | existe                                            |
| demander une image plus petite quand il est en vignette | la source sait à quelle taille on la montre                          | **à ajouter** : `image.want(largeur)`, facultatif |
| signalisation                                           | `@nodefony/realtime`                                                 | existe dans le core                               |
| relais des flux                                         | mediasoup : programme natif et ports réseau, dans SON module serveur | à écrire                                          |

mediasoup reste hors du socle et hors de la régie : qui veut une régie locale n'a pas à l'installer.

## 6. Côté serveur

Un kit serveur est un module Nodefony ordinaire : service, configuration, routes. Rien à inventer.

ffmpeg vient en deuxième étape, comme un service qui lance et surveille des tâches : nombre à la fois,
arrêt propre, relance, journal. Le programme est cherché sur la machine, jamais livré ; absent,
l'application démarre et la fonction se dit indisponible. GStreamer : pas maintenant.

## 7. L'ordre

1. **Valider cette proposition** (§ 8).
2. **Refaire ici ce qui touche au contrat** : calques, inserts, transitions, `onOffers`, sorties.
   C'est gratuit tant que rien n'est publié.
3. **Séparer le socle dans ce dépôt**, sans rien déplacer ailleurs : la régie n'atteint le socle que
   par son entrée publique, un test le garde.
4. **L'épreuve** : la régie, plus un petit kit de visio simulé (deux pages, une connexion WebRTC
   locale, sans serveur). Ce qui force à changer le socle est corrigé maintenant.
5. **Le core** : l'agent du core pose le paquet `@nodefony/media` et vérifie un point nouveau — aucun
   paquet `@nodefony/*` ne publie aujourd'hui de code navigateur. Puis la 10.1 sort.
6. **Le dépôt des kits**, avec l'historique (`scripts/media-history.mjs`, à adapter) ; premières
   versions des kits.

**Ce qui bloque la 10.1** : les points 1 à 5. **Ce qui ne la bloque pas** : ffmpeg, mediasoup, mur
d'images, dépôt des kits.

**À réécrire** si c'est validé : le plan de migration (il décrit vingt-cinq entrées dans le paquet
`nodefony`) et le ticket #1258 du core.

## 8. À valider

1. **Le socle est petit** ; la régie, le lecteur et le son 3D sont des kits, hors du core.
2. **Le socle sort expérimental** en 10.1. — **VALIDÉ par l'auteur le 2026-12-30.**
3. **Un seul dépôt** pour tous les kits.
4. **Les calques remplacent l'incrustation** avant la sortie.
5. **L'insert** se place après l'égaliseur, sur une tranche, un bus ou le master.
6. **mediasoup** et ffmpeg viennent après la 10.1.

## 9. Réponse du core sur la faisabilité (2026-12-30)

Relevé par la session du core, en lecture seule, avec un essai jetable ; rien n'est validé par l'auteur.

- **Faisable.** Rangement proposé : `src/packages/@nodefony/media/`, `nodefony/` pour le serveur, `src/`
  pour le navigateur et l'isomorphe ; deux passes de build, deux tsconfig.
- **Workers** (essayé) : bâti tel quel, un Worker n'est pas émis. Chaque `*.worker.ts` doit être une
  entrée du build, son URL réécrite en `.js`. Quatre sont concernés : `encode`, `waveform`, `wake`,
  `mixer`.
- **AudioWorklets en `blob:`** : devraient passer sur une page rendue, pas sur un document servi en
  statique. Déduit de la norme et de la configuration, **non essayé**. Depuis le 2026-12-30, chaque
  processeur existe aussi en fichier, pris d'abord : essayé dans Chrome sous `script-src 'self'`
  (le plan de migration, « Les cinq processeurs »).
- **CSP** : une application générée n'autorise pas `media-src blob:` ; le module serveur doit le déclarer.
- **Les sources d'une application** se déclarent dans son front (`frontend/src/media/sources.ts`), par la
  table de `createSources` ; un relais éventuel est un contrôleur ordinaire de l'application.
- **Isomorphe** : une seule copie par processus, donc importé par son nom public.
- **Première publication** d'un paquet neuf : à la main, par l'auteur (2FA), avant la CI.
- **Peu d'entrées publiques.** Proposition d'ici, d'après l'usage réel : 17 sur 25, 3 à discuter, 5
  internes au départ.
