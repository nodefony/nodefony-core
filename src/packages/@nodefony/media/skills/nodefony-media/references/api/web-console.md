# API — `@nodefony/media/web` — la console

> navigateur seul (Web Audio). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

### Console

`createConsole(graph, { strips?, spatial? })` → `IConsole` — `graph` est `engine.graph`, non nul
après `unlock()` :

- tranches : `addChannel(id, spec)` (une `SourceSpec`, envoyée au master), `removeChannel(id)`,
  `channel(id)` (ou `null`), `channels` ;
- bus : `master`, `addGroup(id, label?)`, `groups`, `addAux(id, label?)`, `removeAux(id)`, `auxes` ;
- écoute : `channel.solo(on)`, `setSoloMode("pfl" | "afl")`, `soloGroup(id, on)` (AFL d'un
  sous-groupe ou d'un auxiliaire), `audition(input | null)` (écouter avant de prendre), `setSoloRoute("speakers" | "separate")`, `soloBus`, `soloing`,
  `soloMode`, `soloRoute`, `soloedGroups`, `auditioning` (l'état de l'écoute),
  `monitor` ;
- sorties (ADR D25) : `addOutput(id, spec)` rend une `IConsoleOutput`, `removeOutput(id)` la
  démonte en entier, `outputs` les liste ;
  - `spec` : `{ source, destination, label?, format?, delayMs? }`. `destination:
{ kind: "stream" }` : un `MediaStream` qui copie un bus (`source` : `master`, un sous-groupe, un
    auxiliaire) ou porte un mix-minus (`source: { from, exclude }`) ; `format` `mono` (le
    défaut, RFC 7587) ou `stereo`. `destination: { kind: "context" }`, `source: "master"` : la
    sortie PROGRAMME, une seule — le chemin du master vers la sortie du contexte audio ; son
    format est celui du mode d'écoute ;
  - `IConsoleOutput` : `id`, `label`, `source`, `destination`, `format`, `channels`,
    `delayMs` et `delay(ms)` (0 à `OUTPUT_DELAY_MAX_MS`, 1 000 ms ; arrondi à l'échantillon ;
    aucun `DelayNode` à 0), `faderDb` et `fader(db)`, `muted` et `mute(on)` (en fondu),
    `output` (le point STABLE d'où dériver ce qui sort, après le retard : le même nœud malgré
    `delay` et `listen`, posé à la première lecture, rendu au retrait), `stream` (un `MediaStream` ;
    `null` pour le programme et hors temps réel), `meter` et `openMeter({ loudness?, weights?,
fftSize?, buffer? })` ;
  - sortie BINAURALE (`IBinauralOutputSpec`, D25 décision 2) : `{ source: "master" | "monitor",
destination: { kind: "stream" }, format: "binaural", decoder?, label?, delayMs? }` — le
    casque de la régie pendant que la salle reste en enceintes. En mode `speakers`, le master y
    est rendu par ses ENCEINTES VIRTUELLES (chaque canal à l'angle de son enceinte, filtres du
    `decoder` ; LFE omis ; un filtre stéréo par enceinte, posé UNE fois derrière le master :
    aucun nœud par tranche). Elle suit `listen` au fond du creux : en `stereo`, la stéréo telle
    quelle ; en `binaural`, ce que rend le décodeur du master. `source: "monitor"`
    (`MONITOR_SOURCE`) : l'écoute de la régie — le bus de solo (PFL, AFL, `audition`) remplace
    le master en fondu tant qu'un solo est actif, quel que soit `soloRoute`, sans filtre (au
    centre de la tête) ; `source: "master"` : le mix, toujours. Elle rend une `IBinauralOutput` :
    une `IConsoleOutput` plus le repli du LFE — `lfeDb`, `lfe(db)` et le témoin `lfeUnrendered`.
    Le LFE est OMIS par défaut (BS.775-4, annexe 4 ; Web Audio §4.5) ; `lfe(db)` (ou `lfeDb`
    dans la spec) replie le canal LFE de l'écoute dans les deux oreilles, en rampe : `db` est le
    gain du canal tel qu'il est sur le master (0 dB : au niveau des autres canaux ; +10 dB : le
    gain de bande qu'une chaîne d'écoute lui donne, BS.775-4 ; `-Infinity` : coupé). Un
    `GainNode` au plus, posé à la première ouverture. `lfeUnrendered` vaut vrai quand l'écoute a
    un LFE et que le repli est coupé : à afficher (« LFE non restitué »), à relire après `listen`
    et `lfe` (aucun événement). `decoder` absent : les filtres
    du mode casque en service, sinon `SpatialError` `option`. Deux canaux ; retard, fader,
    mute, mesure et `.stream` comme toute sortie en flux. Exige `spatial: consolePlacement` ;
  - `openMeter()` rend (promesse) une `IOutputMeter` : `read(out)`, `readPeak(out)` (sans
    allocation), `loudness` (un `ILoudnessTap`, ou `null` avec `loudness: false`), `remove()`.
    Elle mesure ce qui SORT : après le retard, le fader et le mute. Fermée, elle ne pose aucun
    nœud ;
  - changer un retard ne claque pas : une sortie en flux se tait le temps de vider l'ancienne
    ligne et de remplir la nouvelle ; le programme passe d'un câble à l'autre en fondu croisé ;
  - la sortie programme ne pose aucun nœud sans retard : son fader et son mute sont le niveau du
    câble du master vers les haut-parleurs. Un solo écouté sur les haut-parleurs la remplace le
    temps du solo ; sans sortie programme, le master sort tel quel ;
  - RETOUR sur la carte (`ICardOutputSpec`, D25 étape 3) : `{ source, destination: { kind:
"context", channels: [a, b] }, format?: "mono" | "stereo", delayMs?, label? }` — un bus
    (auxiliaire, sous-groupe, `master`) ou un mix-minus vers des canaux de la sortie du contexte,
    comptés depuis 0 : calé à l'échantillon sur le programme. Une sortie `binaural` et
    `createMixMinus(id, spec, { destination })` prennent la même destination. Un retour de source
    `master` est le programme sur SES canaux : un solo sur les haut-parleurs ne le remplace pas.
    Refus codés (`unsupported`) : canal absent de la carte (`destination.maxChannelCount`), tenu
    par l'écoute, tenu par un autre retour, nombre de canaux différent du format ; `listen(mode)`
    est refusé si le mode prend un canal qu'un retour tient. Coût : un nœud d'entrée par retour
    (deux en stéréo), une baie commune, rien par tranche ;
  - NAISSANCE : `faderDb?` et `muted?` d'une sortie en flux ou sur la carte. Réglés après
    l'ouverture, ils partent en rampe depuis 0 dB, et une sortie voulue muette s'entend ;
    ouverte `muted: true` puis `mute(false)`, elle entre en fondu, sans saut. Même chose pour un
    bus : `createBus(id, label?, { faderDb, muted })` ;
  - témoins : `output.aligned` (vrai : sortie `context`, une seule horloge ; faux : un flux, non
    calé) et `console.cardChannels` (par canal de la carte : `"monitor"`, l'identifiant d'un
    retour, ou `null` ; un tableau neuf à chaque lecture, à lire sur un geste) ;
  - `createMixMinus(id, { from, exclude }, { label?, format?, delayMs?, destination? })` : le mix-minus en
    flux, typé `IMixMinus` (rend aussi `spec`, `members` et `exclude(ids)`) ;
  - refus codés (`MediaGraphError`) : `unknown` (bus absent), `duplicate` (identifiant pris),
    `unsupported` (retard hors bornes, format d'un flux autre que mono ou stéréo, destination
    inconnue, seconde sortie programme ou programme d'une autre source que `master`, sonie
    refusée par le contexte, sortie binaurale d'une autre source que `master` ou `monitor` ou
    d'une console sans `spatial`) ;
- placement (D14), seulement avec `spatial: consolePlacement` (de `media/web/spatial`) ; sans lui,
  la console est la console stéréo, et `place`, `diffuse`, `listen` autre que `stereo` lèvent
  `MediaGraphError` `unsupported` :
  - `listen(mode, { decoder? })` (`ListeningMode`, `IListenOptions`), `listening` (une copie gelée) : creux du master et du bus de
    solo (`LISTEN_DIP_S`, 80 ms = 8 τ, −69,5 dB au fond, puis la remontée), étages refaits, master et sous-groupes aux N
    canaux du mode (`IBus.channels`), destination changée au fond du creux ; places gardées ; une
    diffusion que la disposition ne porte pas (sans paire avant) retombe sur la place.
    Vérifié AVANT tout changement : `SpatialError` `channels` si `destination.maxChannelCount` ne
    suffit pas (aucun repli silencieux), ou le code d'une disposition fausse ;
  - au casque (`binaural`, D22) : `decoder` (un `IBinauralFilters`, `KU100` par exemple) ; sans
    lui, le décodeur en service est repris ; aucun en service : `SpatialError` `option`, rien ne
    change. Master et sous-groupes portent alors les 18 canaux du bus casque, le décodeur est
    posé derrière le master (son entrée monte en rampe) ;
  - `masterOutput` : ce que les haut-parleurs reçoivent — le master, ou au casque la sortie du
    décodeur. Change à chaque `listen`, sans événement : vumètre et sonie posés dessus se
    reposent après chaque changement de mode ;
  - **retour multicanal** (D25) : `addOutput(id, { source, format: "5.1" | "7.1", destination: {
kind: "context", channels } })`, 6 ou 8 prises dans l'ordre de `SPEAKER_LAYOUTS`. Source `master`
    ou sous-groupe, format = celui de l'écoute en service, sinon `unsupported`. Tant qu'il est
    ouvert, `listen` vers un autre mode est refusé. `openMeter()` y ajoute `channels`
    (`IChannelLevels`, chargé à la demande) : crête et RMS par canal, `read(peak, rms)` ;
  - `patch(jacks | null, mode?)` : le **patch de sortie** de l'écoute, un par mode — `jacks[c]` est la
    prise du canal `c` (sens INVERSE de `speakerPatch`, sur lequel il l'emporte). 2, 6 ou 8 prises,
    partout sur la carte. Prise absente, double ou tenue : `unsupported`, rien ne change.
    `patchStandard` faux : afficher « ordre non standard, vérifiez le câblage » ;
  - `speakerPatch(map | null)` : le **brassage de sortie** (la baie de la régie) — `map[k]` est
    le canal de la console qui sort sur le canal `k` de la sortie. Il vaut en mode `speakers` dont
    la disposition a `map.length` canaux ; ailleurs, la sortie va droit. Retenu d'un mode à
    l'autre, posé au fond d'un creux (D5), et seulement s'il change ce qui est en service.
    Corrige un câblage aux canaux inversés (test des enceintes) sans toucher au système ; ce
    qui joue sur `ctx.destination` en direct (une sonde de test) n'y passe pas. Refus codé
    `MediaGraphError` `unsupported` si `map` n'est pas une permutation. Coût : aucun nœud sans brassage ; sinon un `ChannelSplitter` et un `ChannelMerger` ;
  - le mode est celui du **master** : un master envoyé aux haut-parleurs d'une salle en
    `binaural` y porte un rendu fait pour un casque. Le casque de la régie, lui, se prend par une sortie
    `binaural` (plus haut), de source `master` ou `monitor` ; un auxiliaire ou un sous-groupe
    n'en a pas ;
  - aux, bus de solo, sorties en flux et mix-minus restent stéréo ; le solo et une tranche non
    placée sortent sur `stereoPair` de la disposition ; mix-minus et sorties d'auxiliaire sont
    pris avant la place : ils ne dépendent pas du mode ;
  - les rendez-vous du creux (destination, canaux rendus, retour des sorties au bus) sont pris
    sur l'horloge AUDIO : un minuteur arrivé trop tôt se réarme (10 ms au moins) ; un contexte
    suspendu les fait attendre sa reprise (`statechange`), sans minuteur ; un mode plus récent,
    `dispose()` ou un contexte fermé les annulent, minuteurs compris ;
  - **enregistrement et sorties en flux** (du master ou d'un sous-groupe) : le mix TEL QU'IL
    SONNERAIT EN MODE STÉRÉO, quel que soit le mode — le rendu stéréo parallèle (chaque tranche
    par sa balance du mode stéréo, diffusions ignorées, jusqu'aux jumeaux des bus). Il n'existe
    que hors du mode stéréo et tant qu'une telle sortie (ou l'écoute AFL d'un sous-groupe, qui
    le prend aussi) est ouverte ; il ne subit pas le creux du changement de mode ; en stéréo,
    les sorties prennent les bus, sans un nœud de plus ;
  - hors ligne (`OfflineAudioContext`), aucun minuteur : un mode qui demande moins de canaux laisse
    les canaux en trop au master, muets ;
- `dispose()` retire tout ce que la console a posé, et rend à la destination ses canaux. (`IConsoleChannel`) : `gain(db)`, `lowCut(on)`, `mono(on)`, `eq(patch)`,
  `send(auxId, { db?, pre?, muted? })`, `pan(-1…+1)`, `mute(on)`, `afv(0…1)`, `replaceInput(input)`, `solo(on)`, `fader(db)`,
  `assign(busId, on)`, `duck(spec | null)`, `dialogue(on)` (le dialogue en avant : présence sur
  ½(G + D) d'une stéréo, sur C d'une multicanale), `place(patch)`, `diffuse(diffusion | null, matrix?)`,
  `headphones("virtual" | "downmix")` (une tranche multicanale au casque, D21 : enceintes
  virtuelles ou descente stéréo ; `MediaPolicyError` `channels` hors multicanal),
  `allows(traitement)`, `state` (dont `position`, `diffusion`), `locked`, `meterIn`, `meterOut` ;
  `id`, `label`, `kind`, `source`, `strip` (`null` sur une `broadcast` : rien n'y est inséré). Sur une source `broadcast` (`locked`), seuls `fader`, `mute`, `afv`, `solo`, `send` et `assign`
  passent ; le reste lève `MediaPolicyError`.
- `afv(gain, at?)` : le son qui suit l'image (D16) — le gain `afvGain(id)` du mélangeur, 0 … 1, en
  rampe (`at` : posée d'avance) ; `afvCurve(values, at, durationS)` : la courbe d'un AUTO ou d'un
  fondu au noir, posée d'avance (D18, F7). Un gain à lui entre le fader et le mute, branché hors du
  repos seulement ; le fader garde sa position ; l'écoute AFL et les envois pré-fader l'ignorent.

- `eq` : grave en plateau (repère `EQ_LOW_HZ`, 80 Hz), médium en cloche (100 Hz à 8 kHz), aigu en
  plateau (repère `EQ_HIGH_HZ`, 12 kHz), ±15 dB. Pour Web Audio, la fréquence d'un plateau est le
  MILIEU de sa pente : posé à 80 Hz, il n'y fait que +7,5 dB sur +15. Les filtres sont donc posés
  à `EQ_LOW_SHELF_HZ` (121 Hz) et `EQ_HIGH_SHELF_HZ` (8,9 kHz) — à faire de même dans un
  égaliseur à toi.
- `pan` est un `StereoPannerNode` : sur une source stéréo, le côté visé MONTE (jusqu'à +6 dB ;
  +5,5 dB à `0.7`).
- Aucun limiteur sur le chemin : un fader haut et le réglage `dialogue` peuvent écrêter.
- `place({ azimuth?, elevation?, distance? })` : le DERNIER étage, après le mute, dans TOUS les
  modes (D14, « 3b ») — PFL, AFL de tranche, envois et mix-minus ne le voient pas : une tranche
  placée y est au centre, en stéréo aussi. En `stereo` (et pour une `music` au casque) : un étage
  `sin(azimut)` plus la distance en gain, qui sonne comme `pan(sin(azimut))` (à l'arrondi près) ;
  la balance de la tranche n'y est pour rien (centrée une fois, à la première place, si elle
  était tournée ; cette première place part de l'azimut `asin(pan)`) ; voix au casque : l'encodeur ambisonique (16 gains), rendu par le décodeur du master ;
  enceintes : VBAP (une source déclarée `mono` est un
  point, une stéréo deux canaux à ±30°). Refusé à `broadcast` (`MediaPolicyError`, `placement`).
- `diffuse("front" | "matrix" | "all" | null, matrix?)` : une stéréo `music` sur les enceintes
  (`upmix`, refusé à `voice` et `broadcast` ; `unsupported` sur une source mono) ; `null` revient
  à la place. Les réglages de `matrix` sont vérifiés à l'appel, quel que soit le mode
  (`SpatialError` `option`).
- `pan(v)` sur une tranche placée ≡ `place({ azimuth: asin(v) })` (arc avant), dans tous les
  modes ; `state.pan` y vaut `sin(azimut)`, l'arrière replié. L'arrière ne se restaure donc pas
  par `pan(state.pan)` : par `place(state.position)`. Une tranche non placée : sa balance, comme
  avant.

`duck({ by, depthDb, attackMs?, releaseMs?, holdMs?, curve? })` est une **promesse** (elle attend
le worklet de détection) ; les contrôles sont faits avant, et lèvent tout de suite :
`MediaPolicyError` hors `music`, `MediaGraphError` `unknown` (voix inconnue) ou `unsupported`
(tranche qui n'est pas `voice`, profondeur non positive, liste vide).

Tranche seule : `createChannelStrip(ctx, kind, options?)` ; logique de solo : `soloFeeds`,
`monitorSource`.

### Diffuser ou enregistrer ailleurs : `loadDelivery` (ADR socle et kits, § 3.5)

Un pilote de l'application ou d'un kit envoie le son et l'image où il veut. Il ouvre une liaison et la
ferme ; l'état, la reprise et l'ordre des fermetures sont à la lib.

```ts
import {
  loadDelivery,
  type IConsole,
  type IDelivery,
  type IDeliveryDriver,
  type IDeliveryFeed,
} from "@nodefony/media/web";

/** Le lien de TON application (WHIP, WebSocket, enregistreur distant) : la lib n'en voit que ces gestes. */
interface IRemoteLink {
  readonly bytes: number;
  onclose: (() => void) | null;
  swap(next: IDeliveryFeed): Promise<void>;
  finish(): Promise<void>;
}
type Connect = (
  feed: IDeliveryFeed,
  signal: AbortSignal,
) => Promise<IRemoteLink>;

const driverOf = (connect: Connect): IDeliveryDriver<{ sent: number }> => ({
  label: "Enregistreur distant",
  async open(feed, host) {
    // Lever ici : l'ouverture a échoué. host.signal : on n'en veut plus.
    const link = await connect(feed, host.signal);
    link.onclose = () => host.lost(new Error("link closed")); // la lib ferme, attend, rouvre
    return {
      replace: (next) => link.swap(next), // facultatif : changer d'image sans couper
      stats: () => ({ sent: link.bytes }), // facultatif
      close: () => link.finish(), // attendue avant toute réouverture
    };
  },
});

async function deliver(
  desk: IConsole,
  connect: Connect,
  video: MediaStreamTrack | null,
): Promise<IDelivery<{ sent: number }>> {
  const out = desk.addOutput("air", {
    source: "master",
    destination: { kind: "stream" },
    label: "Antenne",
    format: "stereo",
  });
  const { openDelivery } = await loadDelivery(); // un morceau à part
  const live = openDelivery(
    driverOf(connect),
    { audio: out.stream?.getAudioTracks()[0] ?? null, video },
    { onChange: (state) => console.log(state, live.failure) },
  );
  // opening → live ; coupé : waiting → opening → live ; retry() réessaie tout de suite
  return live; // à la fin : await live.close()
}
```

- `retry: (attempt, cause) => ms | null` décide de la reprise ; `null` : `failed`. Un refus définitif
  (clé fausse) se reconnaît à `cause`.
- Une piste finie (`ended`) donne `failed` : appeler `replace` avec une piste neuve.
- Ne jamais arrêter les pistes dans `close` : elles servent ailleurs.

### Un traitement à soi : les inserts (ADR socle et kits, § 3.2)

`console.inserts(id)` rend les inserts d'une tranche, d'un sous-groupe, d'un auxiliaire ou du
`"master"`. Sur une tranche, le traitement est avant la balance et le fader ; sur un bus, **après le
fader**.

```ts
import type { IConsole, IInsertDriver } from "@nodefony/media/web";

const limiter: IInsertDriver<{ threshold: number }> = {
  label: "Limiteur",
  defaults: { threshold: -3 },
  // prepare: (ctx) => ctx.audioWorklet.addModule(url), // si c'est un AudioWorklet
  clamp: (s) => ({ threshold: Math.min(0, Math.max(-40, s.threshold)) }),
  open: ({ context }, s) => {
    const node = new DynamicsCompressorNode(context, {
      ratio: 20,
      knee: 0,
      ...s,
    });
    return {
      input: node,
      output: node,
      latencyS: 0.006, // celui de ce nœud : les autres chemins l'attendront
      tune: ({ threshold }) =>
        node.threshold.setTargetAtTime(threshold, context.currentTime, 0.01),
      close: () => node.disconnect(),
    };
  },
};

async function insertLimiter(desk: IConsole): Promise<void> {
  const slot = await desk.inserts("voice").add("limiter", limiter);
  slot.tune({ threshold: -6 });
  slot.enable(false); // contourné en fondu, puis débranché
  desk.inserts("voice").remove("limiter");
}
```

- **La liste** : `list` (chaque insert : `id`, `label`, `settings`, `state`, `failure`, `latencyS`,
  `reductionDb`, `enable(on)`), `latencyS` (la somme), `add(id, driver, { settings, at, on })`, `move(id, at)`,
  `remove(id)`, `onChange(fn)`.
- **`state`** : `on`, `off`, ou `failed` — tombé ou refusé à cette place ; le son direct passe, et
  `enable(true)` réessaie. Un AudioWorklet dit sa chute par `onFail` (`processorerror`).
- **`close` d'un AudioWorklet** : le débrancher ne l'arrête pas. Lui poster « stop », après quoi son
  `process` rend `false` ; jamais `false` avant (`references/pieges.md`, « Un AudioWorklet »).
- **`open` est rappelé** quand l'écoute change de format (`channels`, `bed`). Sur un lit
  `"ambisonic"`, un traitement doit agir pareil sur tous les canaux, sinon les directions bougent.
- **Refus** : source `broadcast` (`MediaPolicyError`) ; point inconnu, nom déjà pris, fabrique de
  tranches qui ne les porte pas (`MediaGraphError` : `unknown`, `duplicate`, `unsupported`) ; plus
  de 100 ms de retard sur un chemin (`delay`).

#### Un insert qui retarde : qui attend qui

Rien à faire : quand un insert annonce un `latencyS`, tous les chemins qui se rejoignent (master,
sous-groupe, auxiliaire, N-1, solo) y arrivent ensemble, à l'échantillon. Contourner un insert ne
change pas son retard. Un changement s'installe en glissant, en 1 à 2 secondes, sans clic.

```ts
import type { IConsole } from "@nodefony/media/web";

function tuneDelays(desk: IConsole): number {
  desk.delays.setLive("mic", true); // je m'écoute en parlant : jamais d'attente
  desk.delays.returnOf("reverb-return", "reverb"); // cette tranche ramène cet auxiliaire
  desk.delays.enable(false); // plus personne n'attend
  return desk.delays.at("master"); // le retard du son à cette sortie, en s : à donner à l'image
}
```

- **`IInsertDelays`** : `on`, `enable(on)`, `live`, `setLive(id, on)`, `returnOf(id, auxId | null)`,
  `at(id)`, `onChange(fn)`.
- **`at(id)`** : une tranche, un bus, `"master"` ou une sortie (son `delayMs` compris) ; il donne
  l'arrivée, pas le glissement en cours. 0 pour un point inconnu.
- **L'image** : un enregistrement prend `soundDelayS: () => desk.delays.at("rec-mp4")`
  (`createMp4Capture`), relu à chaque image. Ne pas l'ajouter si la source date déjà ses images avec
  ce retard. L'écran d'antenne (`createMixer`) et ses sorties n'attendent PAS : le son y suit l'image
  de `at("master")`, 5 ms avec le limiteur livré, 100 ms au plus (`delay`). Au-delà d'une image
  (40 ms à 25 images/s), préférer un insert moins long.
- **`setLive`** : la tranche n'attend personne et personne ne l'attend. Dans un sous-groupe mêlé, elle
  attend avec lui : l'envoyer droit au master.
- **`returnOf`** : la console ne voit pas le branchement d'un retour d'effet ; sans cette ligne, le
  direct ne l'attend pas.

#### Deux inserts prêts : compresseur et limiteur

```ts
import { loadDynamics, type IConsole } from "@nodefony/media/web";

async function addDynamics(desk: IConsole): Promise<void> {
  const { COMPRESSOR, LIMITER } = await loadDynamics(); // un morceau à part, chargé une fois
  const comp = await desk.inserts("voice").add("comp", COMPRESSOR, {
    settings: { thresholdDb: -24, ratio: 4 },
  });
  await desk.inserts("master").add("lim", LIMITER); // −1 dBTP
  console.log(comp.reductionDb); // la réduction en ce moment, en dB (≤ 0) : à lire à chaque image
}
```

- **Compresseur** (`ICompressorSettings`) : `thresholdDb` −20, `ratio` 3, `kneeDb` 6 (le coude
  commence AU seuil, il est au-dessus), `attackMs` 10, `releaseMs` 150 (63 % du chemin),
  `gainDb` 0. Aucun retard. Il mesure la crête, tenue 12,5 ms. Le gain de sortie se règle à la
  main, jamais tout seul.
- **Limiteur** (`ILimiterSettings`) : `ceilingDbtp` −1 (EBU R 128-2023, recommandation m, en
  production ; un diffuseur peut demander moins), `releaseMs` 100. Retard fixe, annoncé par
  `latencyS` : 249 échantillons à 48 kHz, 5,2 ms. La crête vraie est celle de l'UIT-R BS.1770-4,
  annexe 2 : suréchantillonnée 4 fois. Cette mesure peut lire jusqu'à 0,55 dB trop bas pour un son
  à 0,45 fois la fréquence d'échantillonnage (même annexe, appendice 1).
- **Bornes** : `COMPRESSOR_RANGES`, `LIMITER_RANGES`, dans le même morceau ; hors bornes, la valeur
  y est ramenée. `compressorReduction(level, settings)` donne la courbe à dessiner.
- **Un seul gain pour tous les canaux** : ni l'image stéréo, ni une scène 5.1, ni les directions au
  casque ne bougent. Au casque, le canal W seul commande le compresseur.
- **Rien à réduire** : les échantillons sortent identiques, au retard près pour le limiteur.
- **Le plafond vaut à la SORTIE de l'insert.** Après lui, un fader ou des tranches qui
  s'additionnent peuvent le repasser : pour borner ce qui sort, le poser en dernier sur le master.
  Au casque, le master porte un champ que le décodeur binaural transforme ensuite : le plafond n'y
  borne pas ce qu'entendent les oreilles.
- **Pas `DynamicsCompressorNode`** (Web Audio API §1.19) : deux canaux au plus, un gain de
  rattrapage ajouté d'office, 6 ms de pré-retard, un coude laissé au navigateur.

### La tranche multicanale — 5.1, 7.1 (ADR D21)

```ts
import type { IConsole } from "@nodefony/media/web";

// Un fichier 5.1 : le conteneur NOMME la disposition quand l'ordre des canaux est établi.
// `node` : le son de la piste (`track.node` d'une source `openContainerSource`).
function addFilm(desk: IConsole, node: AudioNode): void {
  desk.addChannel("film", {
    node,
    kind: "music",
    label: "Film",
    layout: "5.1",
  });
  desk.channel("film")?.place({ azimuth: 90 }); // toute la scène tourne de 90° (le LFE ne tourne pas)
  desk.channel("film")?.dialogue(true); // présence sur C, les autres canaux baissés
  desk.channel("film")?.headphones("downmix"); // au casque : la descente stéréo plutôt que les enceintes virtuelles
}
```

- **La disposition se DÉCLARE** (`layout: "5.1" | "7.1"` dans la `SourceSpec`), jamais devinée du
  nombre de canaux. Les canaux sont dans l'ordre de la lib (`SPEAKER_LAYOUTS`, D14) : 5.1 = L, R,
  C, LFE, SL, SR ; 7.1 = L, R, C, LFE, BL, BR, SL, SR. `openContainerSource` nomme une piste
  dont l'ordre est établi ; un ordre inconnu reste un NOMBRE de canaux, et passe par la descente.
- **Qui peut être multicanal** : `music` et `broadcast` (la mire). Une `voice` nommée est
  refusée (`MediaPolicyError` `channels`) : une voix est un point.
- **La tranche à N canaux** : entrée, coupe-bas, intensité, égaliseur, pré-fader, fader, mute, son
  qui suit l'image, envois et dialogue — chaque nœud à N canaux `explicit` `discrete`, mêmes
  rampes et mêmes bornes que la stéréo. Les écoutes PFL / AFL et les envois passent par la
  descente stéréo. Un vumètre par canal (`meterChannels`).
- **Refusés à N canaux** (`MediaPolicyError` `channels`, un refus codé) : la balance et le mono
  (des formules de paire ; `StereoPannerNode` borné à 2 canaux), la nuit (`DynamicsCompressorNode`
  aussi ; un compresseur LIÉ sur N canaux demande un `AudioWorklet`, chantier à part), la
  diffusion, et le dialogue d'une disposition sans C. **`allows(traitement)` le dit avant** :
  l'interface grise le bouton au lieu d'attraper l'erreur.
- **Ce que devient la source selon l'écoute** :

  | Écoute                       | Sans `place`                                                                                                                                                                                    | Avec `place({ azimuth })`                                                                                       |
  | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
  | enceintes, MÊME disposition  | l'identité : aucun nœud                                                                                                                                                                         | la scène tourne : chaque canal principal à l'angle de son enceinte + la rotation, en VBAP à puissance constante |
  | enceintes, autre disposition | une matrice fixe (VBAP, LFE au LFE)                                                                                                                                                             | idem                                                                                                            |
  | stéréo                       | la descente ITU-R BS.775 (`downmixMatrix`)                                                                                                                                                      | sans effet                                                                                                      |
  | casque (`binaural`)          | `headphones("virtual")` (défaut) : chaque canal principal encodé à l'angle de son enceinte dans le bus ambisonique, rendu par le décodeur du master (D22), LFE omis ; `"downmix"` : la descente | la rotation tourne les enceintes virtuelles ; sans effet en descente                                            |

- **La rotation** ne prend que l'azimut (ni hauteur ni distance) ; elle glisse comme une voix
  (D14 : puissance constante pendant le trajet — des rampes gain par gain perdraient 0,4 dB sur un
  pas de 15°). Le LFE ne tourne jamais.
- **Ne jamais laisser le navigateur convertir** : au-delà du 5.1, `channelInterpretation`
  `"speakers"` retombe sur `"discrete"` (la spécification ne définit rien d'autre) ; la lib pose
  ses propres matrices, en `discrete`.
- **`broadcast` multicanal** (la mire, BLITS, la séquence UER) : câbles directs, fader et mute
  seulement, comme toute `broadcast`.
- Preuves : `tests/clientMediaSpatialConsole.test.ts`
  (hors ligne : 5.1 sur 5.1 à 0 dB, 5.1 ↔ 7.1 à puissance constante, coefficients de la descente,
  aucun saut aux changements de mode, rotation de 0° et 360°) ; banc `clientMediaMultichannelChrome`.
