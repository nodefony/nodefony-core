---
adr: 13
title: Terminal de développement — un seul propriétaire, un modèle d'écran pur, une invite à actions
lang: fr
navTitle: Terminal de développement
date: 2026-10-04
status: proposed
deciders: [Christophe CAMENSULI]
tags: [cli, dev, terminal, supervisor, ia]
---

# ADR-0013 — Terminal de développement : un seul propriétaire, un modèle d'écran pur, une invite à actions

📍 [Documentation](../index.md) › [Décisions d'architecture](README.md) › **ADR-0013**

## Statut

Proposé (2026-10-04), contre-revu avant toute ligne de code. **Livré en partie** : les §1 à 6
(propriétaire unique, modèle d'écran pur, foyers, `DevTerminal`, canal IPC) et l'annotation des
outils MCP le sont — #535, #536, #537 et #540 fermés. Restent proposés le §7 (l'invite, #538) et
le §8 (l'assistant local, #539), ouverts sans jalon : l'ADR passera à « accepté » quand ils seront
tranchés ou retirés.

**Nom (#1057)** : ce terminal se nomme le **Deck** — le pupitre devant lequel on pilote
l'application. C'est le nom employé dans la documentation et à l'écran ; le code garde ses
noms (`DevTerminal`, `DevSupervisor`).

**Amendement proposé (2026-11-23)**, issu de l'audit du terminal
([#896](https://github.com/nodefony/nodefony-core/issues/896)), décisions D1 à D7 validées par
l'auteur et portées par [#903](https://github.com/nodefony/nodefony-core/issues/903) : le §11
(zone centrale à plusieurs vues) est neuf ; les §2, §3, §5, §6, §7, §8 et §9 sont amendés en
place, chaque amendement marqué **« Amendement #903 »** ; la section « Normes et antériorités »
est ajoutée. Aucune ligne de code avant la relecture de l'auteur. Epic
[#534](https://github.com/nodefony/nodefony-core/issues/534) ; sous-tickets
[#535](https://github.com/nodefony/nodefony-core/issues/535) (modèle d'écran),
[#536](https://github.com/nodefony/nodefony-core/issues/536) (propriétaire unique),
[#537](https://github.com/nodefony/nodefony-core/issues/537) (barre figée),
[#538](https://github.com/nodefony/nodefony-core/issues/538) (invite),
[#540](https://github.com/nodefony/nodefony-core/issues/540) (annotations des outils MCP),
[#539](https://github.com/nodefony/nodefony-core/issues/539) (assistant local). Prolonge l'écran
de démarrage de [#533](https://github.com/nodefony/nodefony-core/issues/533). Compatible avec
l'[ADR-0004](0004-inference-llm-backend-supervise.md) (inférence orchestrée, jamais embarquée) et
le [livre blanc de la couche IA](../ia/livre-blanc-couche-ia.md).

**Amendement #538 (lot 3, 2026-11-28) — la voie en direct.** Décisions de l'auteur des 25/11,
26/11 et 28/11, consignées dans [#538](https://github.com/nodefony/nodefony-core/issues/538) :
le §6 remplace les trois messages `command-*` de l'amendement #903 par UN membre qui porte des
trames JSON-RPC 2.0 ; le §7 remplace le routage DÉCLARÉ (`execution`) par un routage CONSTATÉ
(`readState()` présent ou non) ; deux tables s'enrichissent, « Normes et antériorités » et
« Alternatives écartées ». Chaque passage est marqué **« Amendement #538 (lot 3) »**.

## Contexte

`nodefony development` fait tourner **deux processus dans un terminal** : le superviseur (premier
plan, surveille les sources, reconstruit, relance) et le serveur (enfant détaché, son propre
groupe de processus). Depuis #533, le serveur dessine une barre d'état en bas du terminal ; le
superviseur efface cette barre avant chacune de ses écritures, par un protocole d'effacement
croisé sur le canal IPC.

Trois besoins dépassent ce modèle :

1. **La barre doit rester en bas pendant qu'on remonte le journal.** Elle n'est aujourd'hui que la
   dernière ligne écrite : elle défile avec l'historique du terminal.
2. **Une invite `❯`** dans la barre, pour lancer une commande du CLI sans second terminal.
3. **Un assistant** répondant en langage naturel, adossé à un modèle qui tourne sur la machine.
4. **Plusieurs sorties à la fois** (amendement #903). Le superviseur devient l'hôte du
   développement : la sortie du serveur, celle de Vite (#692), celle d'une commande de l'invite,
   plus tard celle de l'assistant (#539) et de sous-agents, en onglets ou en écran partagé, avec
   des menus en surimpression. Le modèle de #535 ne connaît qu'UN historique, UN état de
   défilement et trois zones empilées pleine largeur ; y brancher Vite ou l'invite puis le
   refaire paierait le travail deux fois, et réécrirait à chaque fois le défilement, qui a déjà
   coûté cher (#533 à #537).

Les faits qui contraignent la solution, au code :

- `src/nodefony/src/service/dev/DevSupervisor.ts#DevSupervisor.#spawnChild` — le serveur est lancé `detached` sous
  POSIX : un groupe en arrière-plan qui LIT le terminal reçoit `SIGTTIN` et est suspendu. Seul le
  superviseur (il reçoit Ctrl+C, `SIGINT` — `DevSupervisor.ts#DevSupervisor.#forceShutdown`) peut lire le clavier.
- `src/nodefony/src/service/dev/DevSupervisor.ts#DevSupervisor.#spawnChild` — `stdio: ["inherit", "inherit", "inherit",
"ipc"]` : le serveur écrit directement dans le terminal.
- `src/nodefony/src/service/dev/DevSupervisor.ts#DevSupervisor.#log` et `src/nodefony/src/service/dev/DevBuilder.ts#DevBuilder.#startSpin` — le
  superviseur écrit lui aussi en direct, et anime son spinner de build par `\r`.
- Un terminal ne fige rien dans son propre historique. Une zone de défilement (`DECSTBM`) a été
  essayée en #533 : historique vidé, Windows Terminal ne garde pas ce qui en sort, terminal cassé
  au `kill -9`.
- `src/nodefony/src/runtime/isTerminal.ts#isTerminal` (`isTerminal`, qui lit `isTTY`) — la porte unique où le code constate « suis-je dans
  un terminal ? ». Quatorze lectures directes de `process.stdout.columns` la contournent encore,
  dans sept fichiers.
- Vite n'est PAS concerné : son hôte tourne en tube, sans couleur
  (`src/packages/@nodefony/frontend/nodefony/service/viteFamily.ts#ViteFamily.addedEnv`,
  `FORCE_COLOR: "0"`), et `clearScreen: false` lui est imposé
  (`src/packages/@nodefony/frontend/nodefony/service/viteHost.ts#viteHostInlineConfig`) ; il ne
  touche jamais le terminal et n'efface jamais l'écran.
  L'amendement #903 n'y change rien : quand le superviseur portera Vite (#692), sa sortie aura
  un canal à elle (§11), et n'écrira toujours pas dans le terminal.

Faits ajoutés par l'audit de #896 (amendement #903) :

- `src/nodefony/src/service/dev/DevTerminal.ts#DevTerminal` — un seul historique pour toutes les
  sources, un seul état de défilement (ancre, hauteurs, plancher, sélection).
- `TranscriptSource` (retiré par #932, remplacé par les canaux de
  `src/nodefony/src/service/dev/devHistory.ts#DevHistory`) — union FERMÉE de cinq
  sources, sans Vite ni identifiant d'agent ; `devTranscript.ts#DevTranscript.indexOf` suppose
  des `seq` contigus, donc aucune vue filtrée.
- `src/nodefony/src/service/dev/devFrame.ts#frameLayout` — trois zones pleine largeur ;
  `DevTerminal.ts#DevTerminal.#drawFrame` termine chaque ligne par `ESC[K`, qui effacerait un
  volet voisin.
- `src/nodefony/src/service/dev/DevTerminal.ts#DevTerminal.addFocus` — sans plein écran, aucun
  foyer n'est branché : aucune saisie en surface `inline`. Et `suspend` (§5) n'existe pas encore.
- En rafale en direct, chaque ligne se décale : le diff par ligne réécrit tout l'écran à chaque
  image (jusqu'à ~62 par seconde). Le retour de `write` est ignoré : aucune image n'est sautée
  quand le terminal ne suit pas.

## Décision

### 1. Le superviseur est le SEUL propriétaire du terminal

Il lit le clavier, écrit l'écran, tient l'historique. La sortie du serveur transite par lui
(`stdio: ["ignore", "pipe", "pipe", "ipc"]`, en rendu humain dans un terminal hors `--debug`). Le
protocole d'effacement croisé (`guardSharedTerminal`, `status` / `status-erased`) disparaît.

- **Le superviseur lui-même n'écrit plus jamais sur son flux en propre** : ses lignes `[dev]` et
  son spinner de build passent par `DevTerminal.ingest("supervisor", …)`. Sans quoi il y aurait de
  nouveau deux écrivains — le superviseur et son propre écran.
- **Verdict transmis au serveur** : `NF_DEV_TERMINAL` porte ce que le superviseur a constaté. Le
  serveur le lit UNE fois à la porte (`isTerminal`, plus une voisine `terminalSize`), le mémoïse,
  puis le **retire de `process.env`** : un petit-enfant du serveur (`npm install`, une commande
  lancée depuis la console d'administration) n'en hérite pas et ne se croit pas en terminal. Le
  verdict déclare `input: false` : `isTerminal(process.stdin)` reste faux, aucune commande du
  serveur n'attend une saisie qu'elle ne recevra jamais.
- **`FORCE_COLOR`** est posé pour les bibliothèques de couleur du processus serveur (nom de
  l'écosystème, qu'on ne possède pas). Les deux lecteurs de couleur du dépôt qui consultent
  `isTTY` en direct passent par la porte : le défaut d'import de `src/nodefony/src/syslog/logColor.ts`
  et `shouldAnimate` de `src/nodefony/src/cli/progress.ts#shouldAnimate`.
- **Deux tubes ne garantissent pas l'ordre relatif entre `out` et `err`** (aujourd'hui, `inherit`
  ordonne par appel système). C'est le prix du champ `stream` de l'historique ; il est accepté.
- **Sans superviseur** (`--no-watch`), le serveur garde `StatusLine` et dessine lui-même, comme
  aujourd'hui : `StatusLine` est partagée, pas déplacée.

### 2. Deux surfaces, un modèle

| Surface      | Ce qu'elle fait                                                                                                           | Quand                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fullscreen` | écran alternatif, historique tenu par nous, molette traduite ou captée ; journal, invite et barre dessinés à chaque image | par défaut sous macOS et Linux, DEMANDÉ sous Windows (`--ui` ou `NF_DEV_UI=1`) ; toujours : clavier en terminal, et le terminal répond à la sonde |
| `inline`     | le rendu de #533 : le contenu part dans l'historique natif, invite et barre redessinées en dernières lignes               | par défaut sous Windows ; ailleurs en repli : terminal muet, clavier hors terminal, `--no-ui`, `NF_DEV_UI=0`                                      |

- **Le plein écran est le défaut sous macOS et Linux, opt-in sous Windows.** Les preuves sont
  faites là où il est le défaut — capture de la souris et sélection par l'application,
  contre-revue du code de la grappe, essais dans un terminal réel et bancs sous pseudo-terminal ;
  il ne l'est pas sous Windows, où rien n'a jamais été exécuté : c'est une POLITIQUE dite comme
  telle, pas une capacité déduite de la plateforme — la sonde, elle, constate toujours le
  terminal. Sans demande, un terminal muet ou un clavier hors terminal retombent en `inline` sans
  un mot ; demandé, le repli est nommé. Un agent qui pilote un pseudo-terminal l'écarte d'un
  signal EXPLICITE (`--no-ui`, `NF_DEV_UI=0`, `--output plain`) : on ne devine jamais « c'est une
  IA ». Une valeur de `NF_DEV_UI` autre que `0` ou `1` est ignorée, et nommée.
- **La sonde** est une requête de position du curseur (`ESC[6n`, réponse `ESC[ligne;colonneR`),
  universelle chez les terminaux à séquences VT : une réponse ⇒ écran alternatif utilisable. La
  sortie synchronisée (mode `2026`) est demandée EN PLUS par DECRQM et reste optionnelle. Le plein
  écran n'est jamais conditionné à DECRQM, extension que tous les terminaux n'implémentent pas.
- **La souris** — deux régimes, un interrupteur (`--mouse` / `--no-mouse` / `NF_DEV_MOUSE`) :
  - **laissée au terminal** (`--no-mouse`, et le défaut sous Windows) : seul le défilement alterné (mode `1007`) est posé ; le
    terminal traduit la molette en flèches, la sélection native marche sans touche. Ce régime
    perd la molette là où le terminal ne traduit pas : Terminal.app par défaut, tmux, JediTerm ;
  - **captée** (le défaut hors Windows, `--mouse`) : clics (`1000`), glisser bouton tenu (`1002`), coordonnées SGR
    (`1006`) — jamais `1003` (tout mouvement : une inondation) ni `1004`. C'est le seul régime
    qui rend la molette uniforme partout où la souris est rapportée. La sélection est alors
    DESSINÉE par l'application (patron Claude Code, opencode, Textual) : extrémités en (entrée,
    colonne) de l'historique, jamais en coordonnées d'écran — un défilement pendant le glisser,
    une ligne qui arrive, un repli différent ne la perdent pas ; double clic = mot (un chemin
    suivi de sa ligne et de sa colonne, une URL), triple = ligne logique ; glisser au bord fait défiler ; copie au
    relâchement. Hors du journal, un CLIC sur une adresse (la barre d'état) la copie : les zones se
    lisent sur la ligne affichée (`devSelection.ts#lineZones`) — la cible d'un lien OSC 8 fait foi, sinon
    l'adresse écrite en clair ; une adresse raccourcie à l'écran (`…`) est DITE, jamais copiée fausse.
    Le type de zone est une union ouverte : les zones que le serveur publiera (actions de l'invite
    #538, services portés par le superviseur #692) s'y brancheront sans changer le geste.
    La sélection native reste possible avec la touche du terminal, que l'aide de
    l'invite (#538) nommera (`fn` sous Terminal.app, `⌥` sous iTerm2, `maj` ailleurs) — la barre ne
    porte pas d'aide permanente.
  - `1007` est posé dans les deux régimes : là où la capture est refusée par un réglage du
    terminal (iTerm2, Terminal.app, Warp), la molette arrive encore, en flèches. Un cran capté
    défile de trois lignes, comme un cran traduit. Ce refus se CONSTATE : capture demandée, aucun
    évènement souris reçu, et une molette traduite — la barre le dit une fois, avec le repli
    `Alt+1…9` pour les onglets (`DevTerminal.ts#DevTerminal.#observeMouse`).
  - **Le presse-papiers se choisit sur le contexte** : session SSH ⇒ OSC 52 seule (un outil
    distant copierait sur la MAUVAISE machine, sans erreur) ; tmux ⇒ son tampon d'abord ;
    poste ⇒ `pbcopy`, `wl-copy`, `xclip`, `xsel`, PowerShell `Set-Clipboard` (jamais
    `clip.exe`), OSC 52 en dernier. « Copié » n'est dit que sur le code 0 d'un outil ; OSC 52
    n'a aucun accusé de réception et se dit « non confirmée ».
  - La capture suit le plein écran : par défaut sous macOS et Linux, opt-in sous Windows.
    `--no-mouse` rend la souris au terminal — la sélection native redevient directe, au prix
    de la molette là où le terminal ne la traduit pas.
- **Windows** : PgUp/PgDn/Début/Fin défilent partout. La console ne rapporte la souris à un
  programme en mode brut que depuis Node 24.2 (libuv 1.51) : en deçà, `--mouse` est refusé en le
  disant — c'est une DÉDUCTION de la version, assumée, car l'activer pour la constater ferait aussi
  perdre la molette de `1007`. La molette reste à prouver à la main sous Windows Terminal.
- Un pseudo-terminal qui répond à la sonde (tmux lancé par un agent) n'obtient le plein écran que
  si on le lui demande ; `--no-ui` et `--output plain` restent les issues, documentées.

Les deux surfaces consomment le **même modèle** et rendent la **même** invite.

**Amendement #903 (D3) — `inline` est un repli DÉGRADÉ, pas une seconde surface complète.**

- Il rend le flux FUSIONNÉ des canaux, chaque ligne préfixée par son canal quand il y en a plus
  d'un, plus une invite d'UNE ligne. Onglets, écran partagé et bandes en surimpression (§11)
  n'existent qu'en plein écran.
- UNE écriture par paquet : effacement de la barre, contenu, barre redessinée, composés par
  `DevTerminal` en une chaîne. L'interception de `StatusLine` (`statusLine.ts#StatusLine`) reste
  un filet pour le mode sans superviseur, pas le chemin nominal.
- Les foyers y sont branchés : l'invite existe aussi en `inline` (aujourd'hui, aucun foyer hors
  plein écran).
- **Garde-fou ConPTY** : sous Windows Terminal, des écritures positionnées peuvent laisser des
  fragments — Claude Code le documente et force une repeinte complète. Le plein écran y repeint
  donc toute image au lieu de la différencier, tant qu'un banc à la main n'a pas prouvé le diff.
  Le plein écran par défaut sous Windows reste conditionné à cette preuve. Livré à l'étape 6
  (`outputMode.ts#readDevPaint`) : `"full"` sous Windows, `"scroll"` ailleurs, le repli DIT au
  démarrage ; `NF_DEV_PAINT` (`scroll`, `diff`, `full`) l'emporte, c'est la porte de ce banc à la
  main. Une DÉDUCTION assumée : rien ne distingue de l'intérieur une console ConPTY, et repeindre
  est juste partout, seulement plus cher.

### 3. Le modèle d'écran est pur — quatre briques, sans terminal

Fichiers à plat dans `src/nodefony/src/service/dev/` (#535). Identifiants en anglais, prose en
français.

```typescript
// devTranscript.ts — ce que l'écran a montré, borné
type TranscriptSource =
  "server" | "supervisor" | "command" | "user" | "assistant";
interface ITranscriptEntry {
  readonly seq: number; // monotone : un lecteur reprend « depuis seq N », même après éviction
  readonly source: TranscriptSource;
  readonly stream: "out" | "err";
  readonly text: string; // UNE ligne logique, assainie, bornée (16 Kio, tronquée avec marque)
  readonly at: number; // Date.now() à la réception
  readonly run?: number; // relie `❯ status` (source user) à sa sortie (source command)
}
// push(…) · at(i) · since(seq) → entrées postérieures · bytes / length
```

- **Deux plafonds** : 10 000 entrées ET **8 Mio de mémoire** — le second est celui qui compte
  (10 000 × 16 Kio feraient 160 Mio). Éviction par la tête tant que l'un est dépassé. La mémoire
  se compte par entrée (`devTranscript.ts#transcriptEntryCost`) : une surcharge fixe (objet, chaîne,
  case) plus un octet par caractère, deux dès qu'une ligne sort de l'ASCII — compter les octets
  UTF-8 du texte seul laissait passer huit fois le plafond sur des lignes courtes.

**Amendement #903 (D1, D4) — un anneau PAR CANAL, le canal remplace la source fermée.**

- Le canal est un identifiant OUVERT : `server`, `supervisor`, `vite:<nom>`, `run:<n>` (une
  commande de l'invite, sa ligne `❯` comprise), `agent:<id>`. L'union fermée `TranscriptSource`
  disparaît : un producteur neuf (sous-agent, second serveur Vite) ne rouvre pas le modèle.
- Un `DevTranscript` par canal, créé au premier octet reçu (aucun anneau alloué d'avance). Le
  `seq` reste monotone, mais **GLOBAL** à tous les canaux : `since(seq)` et le fil fusionné de
  `inline` se lisent par fusion des anneaux sur `seq`, et un lecteur reprend sans savoir combien
  de canaux existent. Un `seq` n'est donc plus contigu dans un anneau : `indexOf` passe par
  dichotomie (O(log n)).
- **Plafond par canal ET plafond global de 8 Mio** : une rafale de Vite n'évince jamais la pile
  d'un crash du serveur. Retenu : le plafond global évince dans le canal le plus GROS (parts
  égales, `devHistory.ts#DevHistory`) ; une part pondérée se réglerait au banc, l'invariant non.
- Les canaux sont le modèle de données du SUPERVISEUR, pas de l'écran : le terminal n'en est
  qu'un lecteur ; l'assistant en est un autre (il lit le serveur et Vite, écrit les siens) ; la
  console d'administration et le serveur MCP pourront l'être par le lot à la demande (§6).
- **Un seul anneau dans le dépôt** : `CircularBuffer`, jusque-là interne à `Syslog.ts`, sort
  dans `src/nodefony/src/runtime/` (`src/nodefony/src/runtime/CircularBuffer.ts#CircularBuffer`), ÉTENDU de `at(i)` et `shift()` (O(1), sans
  copie — `toArray()` à chaque image allouerait 10 000 cases soixante fois par seconde). `Syslog`
  le réimporte sans changer d'API.
- **Découpe sur le `Buffer`**, une ligne décodée à la fois (`buf.toString("utf8", a, b)`), avec
  `StringDecoder` pour un caractère coupé entre deux paquets : décoder un paquet entier puis le
  découper produirait des chaînes qui retiennent chacune le paquet parent.
- **Une ligne en cours par couple (source, flux)** — `Object.create(null)`, une dizaine de clés au
  plus : le serveur et l'assistant écrivent des fragments en même temps. `\r` réinitialise la
  ligne en cours (un spinner réécrit sa ligne, il n'empile pas cent entrées).
- **Assainissement de TOUTE source** (serveur, commande, modèle) et des chaînes de la barre.
  Gardés : couleurs (SGR), `\r`, effacement de ligne, hyperliens OSC 8 dont l'URL est `http`,
  `https` ou `file` (le serveur en émet, `#hyperlinks` à `BootReporter.ts#BootReporter.#hyperlinks`). Retiré : tout le reste —
  déplacement de curseur, titre de fenêtre, presse-papiers OSC 52, changement d'écran. Rendu ET
  sécurité : une ligne de journal ne pilote pas le terminal du développeur.
- **L'effacement d'écran a un sens** : `ESC[2J` (`CLEAR_SCREEN`, écrit par le serveur au boot,
  `supervisorLink.ts#SupervisorLink.prepareDevScreen`, et au `ready`, `BootReporter.ts#IFrontendReadyPayload.ready`) n'est pas relayé brut ; il devient
  `DevTerminal.clear()` — retour au direct et séparateur en plein écran, `CLEAR_SCREEN` réémis
  dans le repli. La « page propre » de #533 survit.

```typescript
// inputDecoder.ts — octets → évènements, TOUTES les touches dès le premier jour
type InputEvent =
  | { kind: "text"; text: string } // frappe ordinaire, UTF-8 recomposé
  | { kind: "key"; key: Key; ctrl: boolean; alt: boolean; shift: boolean }
  | { kind: "paste"; text: string } // collage entre crochets, UN évènement
  | { kind: "wheel"; direction: "up" | "down"; column: number; row: number }
  | {
      kind: "report";
      report: "cursor-position" | "mode";
      values: readonly number[];
    } // réponses de sonde
  | { kind: "unknown"; bytes: string };
// feed(chunk) → InputEvent[] ; flush() pour un Échap isolé (délai ~50 ms : ESC seul ≠ début de séquence)
// un collage qui CONTIENT `ESC[201~` est tronqué là, jamais réinterprété
```

```typescript
// devFrame.ts — l'image, à trois zones fixes
interface IFrame {
  readonly lines: readonly string[];
  readonly cursor: { row: number; column: number } | null; // null tant qu'il n'y a pas d'invite
}
// renderFrame(model, { columns, rows }) → IFrame ; diffFrame(previous, next) → lignes à réécrire
// zones : journal (fenêtre + « ↑ N nouvelles lignes — Fin ») · invite (hauteur 0 avant #538) · barre
// hauteur repliée de chaque entrée mémoïsée par largeur, invalidée au redimensionnement
```

**Amendement #903** : les trois zones fixes deviennent une liste de RÉGIONS rendue par une
fonction pure (§11). Le cache de repli porte les LIGNES repliées, plus seulement leur hauteur —
c'est ce qui permet de comparer une ligne inchangée par identité (§9).

```typescript
// terminalCapability.ts — le verdict, constaté, transmis
interface ITerminalVerdict {
  readonly columns: number;
  readonly rows: number;
  readonly colorDepth: 1 | 4 | 8 | 24;
  readonly charset: ScreenCharset; // startupScreen.ts, règle du logo (cli/brand.ts)
  readonly input: boolean; // false pour le serveur : il ne lit jamais le clavier
  readonly fullscreen: boolean; // le terminal a répondu à la position du curseur
  readonly synchronized: boolean; // DECRQM a vu le mode 2026
}
```

### 4. Les touches vont à un FOYER

Le décodeur alimente une chaîne de foyers ; le premier qui consomme l'évènement l'arrête.

```typescript
interface IInputFocus {
  handle(event: InputEvent): boolean; // true = consommé
}
```

#537 pose trois foyers : **souris** quand elle est captée (sélection, Échap l'efface),
**défilement** (molette, flèches, PgUp/PgDn, Début, Fin) et **global** (Ctrl+C, Ctrl+D ⇒ arrêt
propre). #538 insère l'**invite** juste APRÈS la bande (une bande ouverte garde le clavier),
avant la souris et le défilement (`DevTerminal.ts#DevTerminal.attachPrompt`).

**Amendement #538 — un FOCUS, journal ou invite.** ↑↓ parcourent l'historique de l'invite quand
elle a le focus, et font défiler le journal sinon ; Ctrl+P / Ctrl+N vont toujours à l'historique.
Le focus va au journal par un clic dans le journal, la molette, PgUp/PgDn, Début/Fin sur une
invite vide ; il revient à l'invite par la frappe, l'envoi ou un clic hors du journal. Le curseur
de l'invite n'est montré que quand elle a le focus. La molette ne rejoue donc jamais l'historique :
captée, elle arrive en évènement `wheel` ; traduite par le terminal (souris non captée), un cran
arrive en RAFALE de flèches identiques dans un seul paquet — une touche, même répétée, en envoie
une par paquet — et la rafale défile le journal (`DevTerminal.ts#isArrowBurst`). La chaîne est atteignable hors clavier
(`DevTerminal.dispatch`) : une entrée venue d'ailleurs, plus tard, y entre sans rien rouvrir.

### 5. Une classe compose le tout : `DevTerminal`

Côté superviseur. `DevSupervisor` (déjà 1 664 lignes) lui délègue au lieu de grossir.

```typescript
type DevPhase = "booting" | "building" | "ready" | "restarting" | "crashed";
class DevTerminal {
  ingest(
    source: TranscriptSource,
    stream: "out" | "err",
    chunk: Buffer | string,
    run?: number,
  ): void;
  setStatus(
    view: IStartupView | null,
    context: IStatusContext,
    phase: DevPhase,
  ): void;
  addFocus(focus: IInputFocus): void; // #538 y branche l'invite
  dispatch(event: InputEvent): void; // la chaîne de foyers
  since(seq: number): readonly ITranscriptEntry[];
  clear(): void; // sens de ESC[2J
  suspend<T>(task: () => Promise<T>): Promise<T>; // rend le terminal à un sous-processus, puis le reprend
  close(): void; // restauration, idempotente
}
```

- **La phase appartient au superviseur.** La barre survit désormais au serveur : pendant un build,
  un redémarrage ou après un crash, c'est lui qui sait quoi afficher. `view` est `null` quand le
  serveur n'a rien dit.
- **`suspend`** : l'ingestion continue (borné par l'anneau), le rendu s'arrête, le terminal repasse
  en mode cuit. Un `SIGINT` reçu pendant `suspend` interrompt la commande, jamais le superviseur.
- **`close`** s'appuie sur le protocole de sortie déjà porté par `src/nodefony/src/cli/progress.ts`
  (n'agir que si seul écouteur, se retirer, réémettre par `process.kill`, jamais `process.exit`),
  extrait dans `src/nodefony/src/runtime/` et partagé. Jamais un second protocole sur les mêmes
  signaux : l'un gagnerait, l'autre laisserait un terminal cassé.

**Amendement #903 — la surface de `DevTerminal` suit les canaux et les vues (§11).**

```typescript
class DevTerminal {
  ingestBytes(channel: string, stream: "out" | "err", chunk: Buffer): void; // octets d'un enfant
  appendText(channel: string, text: string, stream?: "out" | "err"): void; // producteur interne (jetons du modèle)
  addView(view: IDevView): void; // une vue de la zone centrale (onglet ou volet)
  openBand(band: IDevBand): () => void; // bande modale ; rend sa fermeture
  setStatus(
    view: IStartupView | null,
    context: IStatusContext,
    phase: DevPhase,
  ): void;
  addFocus(focus: IInputFocus): void;
  dispatch(event: InputEvent): void;
  since(seq: number): readonly ITranscriptEntry[]; // fil fusionné, tous canaux
  clear(): void;
  suspend<T>(task: () => Promise<T>): Promise<T>;
  close(): void;
}
```

- **Deux portes d'ingestion, parce que deux natures de données.** `ingestBytes` découpe sur le
  `Buffer` et décode une ligne à la fois (§3) — ce que l'ingestion actuelle ne fait pas : elle
  décode le paquet entier, puis l'historique refait un aller-retour `Buffer.from` / `toString`
  par ligne. `appendText` reçoit des chaînes déjà décodées (jetons d'un modèle) et ne les
  ré-encode pas. Chacune tient UNE ligne en cours par (canal, flux), affichée par les vues, et
  replie incrémentalement la seule dernière ligne : un flux de jetons ne repaie pas le repli de
  toute la ligne à chaque jeton.
- **`suspend` prête le terminal** (#538, premier consommateur : `/term`,
  `src/nodefony/src/service/dev/DevTerminal.ts#DevTerminal.suspend`). Le plein écran est quitté,
  la garde de restauration retirée (le programme tient le terminal), le rendu s'arrête,
  l'ingestion continue. Le programme fini, une ligne demande une touche, sans quoi sa dernière
  sortie disparaîtrait avec l'écran d'avant (patron de vim `:!` et de lazygit) ; la touche ne va
  nulle part, l'image revient entière. L'arrêt pendant le prêt n'attend pas la touche, et
  `leaveFullscreen` interrompt toute action de l'invite encore en vol — chefs de leur groupe, les
  lancements `!` et `/nodefony` survivaient sinon au superviseur.
- **Une mutation marque sa région** (§11), elle ne programme pas une image complète : `setStatus`
  → la barre ; une ingestion → les vues qui montrent ce canal ; une frappe → l'invite.

### 6. Le canal IPC reste le seul contrat superviseur ⇄ serveur

`src/nodefony/src/service/dev/devChannel.ts`, union discriminée. Il gagne :

```typescript
interface IDevStatusView {
  channel: "nf-dev";
  type: "status-view";
  view: IStartupView;
  context: IStatusContext;
} // serveur → superviseur
interface IDevResize {
  channel: "nf-dev";
  type: "resize";
  columns: number;
  rows: number;
} // superviseur → serveur
```

- **Aucun type neuf pour la barre** : `IStartupView` (`startupScreen.ts#IStartupView`) est déjà un objet
  plat (le rendu `json` le sérialise), consommé tel quel par `renderStatusBlock` /
  `renderStatusLine` avec `IStatusContext`.
- **Le redimensionnement** : `terminalSize()` lit le verdict au boot puis le dernier `resize` reçu ;
  l'écoute s'installe à la porte, dans le cœur.
- Il perd `status` et `status-erased`.
- **Les lignes du journal ne passent jamais par l'IPC au fil de l'eau** (un JSON par ligne
  coûterait) : elles empruntent les tubes. Un **lot borné à la demande** (`transcript-request` /
  `transcript-batch`, servi par `since(seq)`) reste un membre légitime de l'union, le jour où la
  console d'administration ou un agent lira l'historique par le plan d'administration.
- ~~**Ni l'invite ni l'assistant n'ajoutent de message**~~ — **Amendement #538 (lot 3) — la
  voie en direct.** L'assistant n'en ajoute toujours aucun : il parle à l'application par son
  serveur MCP (§8). L'INVITE en ajoute UN.

**En clair.** Taper `/nodefony env` dans l'invite lance aujourd'hui un second `nodefony` : 1,4 s
pour démarrer un noyau entier, alors que le serveur qui tourne a déjà la réponse en mémoire. Le
superviseur va la lui DEMANDER par le tube qui les relie déjà (fd 3) : 0,34 ms. Poser une
question sur un tube et attendre sa réponse exige un numéro par question, un délai, une façon
d'abandonner. C'est exactement ce que fait JSON-RPC 2.0, et le cœur possède déjà un pair JSON-RPC
complet, celui de la socket temps réel (`JsonRpcPeer`). On le réutilise tel quel. On lui apprend
seulement deux gestes qu'il ne sait pas encore faire, abandonner une question et répondre en
plusieurs morceaux, sous les noms que LSP leur a déjà donnés. Et il n'y a qu'UNE question
possible : « exécute cette commande ». Le serveur répond par le résultat, ou par « cette commande
ne se sert pas en direct ». Dans ce second cas, le superviseur la lance comme avant, en
sous-processus. Rien n'est perdu quand le serveur est absent, en build ou planté : la voie en
direct est un raccourci, jamais une dépendance.

```typescript
interface IDevRpc {
  channel: "nf-dev";
  type: "rpc";
  frame: object; // une trame JSON-RPC 2.0 ; sa forme est jugée par le pair, pas par le garde
} // dans les deux sens
```

Les dix membres existants ne bougent pas. Les trois membres `command-request`, `command-result`
et `command-cancel` de l'amendement #903 sont **retirés avant d'avoir existé** : corrélation,
délai, annulation et flux sont le travail d'un pair JSON-RPC, et le cœur en a déjà un.

**Trois couches, comme la socket temps réel** — rien de neuf à écrire sous l'enveloppe :

| Couche    | Socket temps réel                                                    | Canal de développement                                                                        |
| --------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| transport | `src/nodefony/src/realtime/IRealtimeTransport.ts#IRealtimeTransport` | IPC de Node, fd 3 (`src/nodefony/src/service/dev/DevSupervisor.ts#DevSupervisor.#spawnChild`) |
| codec     | `src/nodefony/src/realtime/IFrameCodec.ts#IFrameCodec`, négocié      | aucun : l'IPC sérialise (JSON, défaut de Node)                                                |
| enveloppe | `src/nodefony/src/realtime/JsonRpcPeer.ts#JsonRpcPeer`               | **le même `JsonRpcPeer`**, sortie `IJsonRpcFrameSink.send`                                    |

**~~Une seule action~~ Deux actions : `command.execute`, et `command.complete` (Tab, amendement #538 plus bas).** Le canal est typé par une table, source unique des
deux côtés (`request` chez le superviseur, `registerCall` chez le serveur), dans
`src/nodefony/src/service/dev/devChannel.ts` :

```typescript
/** Les actions que le serveur expose au superviseur — une seule. */
export type DevActions = {
  "command.execute": { in: ICommandExecuteParams; out: CommandExecuteResult };
};

/** Champs de `workspace/executeCommand` (LSP), plus la largeur de l'onglet. */
export interface ICommandExecuteParams {
  /** Nom de la commande, tel que le manifeste le connaît (`env`, `inspect`, `security:user:list`). */
  readonly command: string;
  /** Arguments déjà découpés (`promptAction.ts#splitPromptLine`), sans le nom de la commande. */
  readonly arguments: readonly string[];
  /** Largeur de l'onglet : une part `text` est rendue à cette largeur. */
  readonly columns: number;
}

/** `live: false` : la commande ne se sert pas en direct — une DONNÉE, pas une erreur. */
export type CommandExecuteResult =
  | { readonly live: false }
  | {
      readonly live: true;
      readonly code: number;
      readonly parts: readonly RpcPart[];
    };
```

- **Pourquoi une méthode générique, et pas une par commande** (`env.report`, `inspect.subject`…,
  premier projet) : LSP (`workspace/executeCommand` : `command`, `arguments`), MCP (`tools/call` :
  `name`, `arguments`, réponse en `content[]`) et A2A (des `parts[]`) ont tous la même forme,
  « une commande et ses arguments → des parts typées ». En la reprenant, chaque porte future (outil
  MCP, compétence A2A) se traduit champ pour champ. Une méthode par commande obligerait à ajouter
  une méthode neuve ET une correspondance dans chaque porte, pour chaque commande neuve.
- **`params` est un objet** : JSON-RPC 2.0 §4.2 exige une valeur STRUCTURÉE (objet ou tableau) ;
  `"params": "env"` serait une trame invalide.
- **Les parts** suivent le `Part` d'A2A et le `content` de MCP :

```typescript
export type RpcPart =
  | { readonly text: string; readonly mediaType?: string }
  | { readonly data: unknown; readonly mediaType: string } // une surface qui connaît le type la dessine
  | {
      readonly raw: string;
      readonly mediaType: string;
      readonly filename?: string;
    } // réservé (image, #539)
  | { readonly url: string; readonly mediaType?: string }; // réservé
```

Une réponse porte **toujours au moins une part `text`** : toute surface sait afficher du texte
(une porte MCP le recopie en `content`). Une part `data` s'y ajoute quand une surface sait la
dessiner — `application/vnd.nodefony.env+json` devient un panneau à rubriques dans l'invite.
Une commande de MODULE ne rend que du texte utile : le superviseur ne charge aucun module, il
ne saurait pas dessiner sa donnée.

**Sur le fil** — l'enveloppe `{ channel, type: "rpc", frame }` est omise ci-dessous :

```jsonc
// superviseur → serveur : l'invite a reçu « /nodefony env »
{ "jsonrpc": "2.0", "id": 1, "method": "command.execute",
  "params": { "command": "env", "arguments": [], "columns": 120 } }
// serveur → superviseur
{ "jsonrpc": "2.0", "id": 1,
  "result": { "live": true, "code": 0,
              "parts": [ { "text": "Environnement : development\n…" },
                         { "data": { "runtimeEnv": "development", "vars": [ /* … */ ] },
                           "mediaType": "application/vnd.nodefony.env+json" } ] } }
// une commande sans readState() : le superviseur prend le sous-processus
{ "jsonrpc": "2.0", "id": 2, "result": { "live": false } }
```

**Abandonner : `$/cancelRequest`, comme LSP.**

```jsonc
// Ctrl+C dans l'invite (superviseur → serveur)
{ "jsonrpc": "2.0", "method": "$/cancelRequest", "params": { "id": 1 } }
// le serveur répond QUAND MÊME ; l'appelant a déjà rendu la main et ignore cette réponse
{ "jsonrpc": "2.0", "id": 1, "error": { "code": -32800, "message": "Request cancelled" } }
```

- **En clair** : l'invite n'attend jamais la réponse à un abandon. Elle rend la main tout de
  suite. Le serveur, lui, arrête le travail et répond `-32800`, parce que JSON-RPC veut que
  chaque requête reçoive une réponse. Les deux règles tiennent ensemble.
- L'APPELANT retire la requête de `pending`, coupe son minuteur, retire son écouteur du `signal`,
  rejette avec la raison du signal, PUIS émet la notification. Une réponse arrivée après est
  ignorée, sans audit.
- Le RÉPONDANT abandonne le `signal` du handler. Si le handler finit quand même, sa valeur est
  jetée ; la réponse partie est `-32800`. Si la réponse était déjà partie, la notification est
  ignorée. Un `id` inconnu est ignoré.
- **Un délai expiré annule aussi**, avec la même notification. Sans elle, un handler dont plus
  personne n'attend la réponse continuerait de tourner. Vaut sur TOUS les pairs, socket publique
  comprise.
- **Un `signal` déjà abandonné** rejette sans rien émettre : la requête n'est jamais partie.
- **Le pair est symétrique** : chaque côté n'annule que les requêtes qu'IL a émises. Le registre
  des appels en cours est par pair, donc par connexion.

**Répondre en plusieurs morceaux : `$/progress`, comme LSP.**

```jsonc
// la requête demande un flux : le jeton voyage dans le champ frère meta
{ "jsonrpc": "2.0", "id": 7, "method": "command.execute",
  "params": { "command": "doctor", "arguments": ["--live"], "columns": 120 },
  "meta": { "progressToken": 7 } }
// une étape (répondant → appelant)
{ "jsonrpc": "2.0", "method": "$/progress",
  "params": { "token": 7, "value": { "progress": 1, "parts": [ { "text": "base : joignable\n" } ] } } }
```

- **En clair** : la réponse finale arrive comme d'habitude, et des étapes peuvent la précéder.
  Chaque étape porte le jeton de la requête, pour que l'appelant sache à qui elle appartient.
- Forme LSP : `{ token, value }`. `value` est notre étape (`progress` strictement croissant,
  `total?`, `message?`, `parts?`) ; sans `progress`, le pair numérote.
- Le jeton vit dans le champ frère `meta`, jamais dans `params`. Pourquoi : les `params` du pair
  sont la charge typée du contrat et peuvent être un tableau. Le champ frère existe déjà pour la
  réponse (`src/nodefony/src/realtime/JsonRpcPeer.ts#RpcMeta`). Le jeton vaut l'`id` de la
  requête par défaut : LSP les distingue pour permettre une progression hors requête, sans
  l'interdire.
- Les étapes s'arrêtent à la réponse : le pair retire le jeton. Une étape ne repousse pas le délai.
- `env` et `inspect` ne demandent pas de flux. Il servira à une commande en direct qui en produit,
  puis à l'assistant (#539).

**Les méthodes `$/` sont interceptées par le pair**, avant `onNotification` : elles n'atteignent
jamais les écouteurs de l'application, joker compris (`src/nodefony/src/client/realtime/NodefonySocket.ts#NodefonySocket.dispatchNotification`
transmet aujourd'hui toute notification inconnue). Une REQUÊTE `$/…` reçoit `-32601`, comme LSP
le prescrit.

**Ce que `JsonRpcPeer` gagne** — additif, rien ne change pour un appel existant :

```typescript
// troisième argument de request : un nombre reste le délai, comme aujourd'hui
request(method, params?, options?: number | IRpcRequestOptions);
interface IRpcRequestOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal; // abandon → $/cancelRequest
  readonly onProgress?: (value: IRpcProgress) => void; // demande un flux → meta.progressToken
}
// un handler qui sait s'interrompre ou émettre un flux
registerCall(method, (params, call: IRpcCall) => result);
interface IRpcCall {
  readonly id: JsonRpcId;
  readonly signal: AbortSignal; // créé à la première lecture
  progress(update: IRpcProgressUpdate): boolean; // false : aucun jeton demandé, ou requête close
}
```

- `register` ne change pas : son handler ne reçoit que `params`, aucun objet n'est alloué pour lui.
- Les tables neuves sont paresseuses (`Map | null`) : un pair qui n'utilise ni `registerCall`, ni
  `signal`, ni `onProgress` paie deux comparaisons à `null` par notification entrante.
  `RpcCall` est une classe à champs déclarés au constructeur. L'écouteur du `signal` est posé
  `once` et RETIRÉ à chaque issue. **Non mesuré** : A/B sur le banc de débit de la socket et gate
  mémoire de `@nodefony/http` AVANT de fusionner.
- `dispose` abandonne aussi les handlers ENTRANTS en cours. Sur le canal de développement, c'est
  ce qui arrête un producteur quand le superviseur disparaît.
- `jsonrpc/index.ts#jsonRpcRequest` gagne un quatrième paramètre facultatif, `meta`. La
  bibliothèque est partagée avec la porte MCP : additif là aussi.

**Règles du canal**

- **Un pair de chaque côté.** Côté serveur, l'aiguillage vit dans
  `src/nodefony/src/kernel/supervisorLink.ts#SupervisorLink.listen`, à un seul endroit ; côté
  superviseur, dans l'écoute de `devChannel.ts#listenToServer`. Le garde
  `devChannel.ts#isDevChannelMessage` ne vérifie que « `frame` est un objet non nul » : le pair
  juge le reste (`jsonrpc/index.ts#classifyJsonRpcFrame` — une trame invalide est jetée, jamais
  répondue).
- **🔴 La sortie ne relaie PAS la valeur de `send()`.** `subprocess.send()` et `process.send()`
  rendent `false` sous arriéré alors que le message PART (constaté : 20 envois de 1 Mio, 20
  `false`, 20 reçus). Or `IJsonRpcFrameSink.send` lit `false` comme « non émis » et rejette la
  requête. La sortie rend donc `false` seulement quand le canal est fermé (`connected === false`)
  ou que l'envoi lève.
- **Un pair par enfant.** Le serveur est relancé à chaque rechargement. Le superviseur crée un
  pair au lancement de l'enfant et le dispose à sa sortie (`exit` ou `disconnect`) : les
  requêtes en vol sont rejetées dans l'instant, l'invite n'attend pas son délai. Côté serveur,
  `command.execute` est posé après `onPostReady`, puis le serveur émet la notification
  `dev.ready`.
- **Seules des LECTURES.** Une commande ne se sert en direct que si elle fournit `readState()` (§7),
  qui ne lit qu'en mémoire. Écrire, générer, changer le cycle de vie : sous-processus.
- **Identité** : `kernel/adminPlane/adminCaller.ts#localOperatorCaller` — qui tient le
  superviseur possède déjà le processus. Les secrets restent masqués : le masquage vit dans les
  producteurs, pas dans la porte.
- **Crochets** : `beforeDispatch` et `onFrameAudit` absents — le fd 3 n'est hérité que par l'enfant
  que le superviseur a lancé, et `SupervisorLink.supervised` ferme la porte à un parent étranger.
  `onError` est posé (vers le journal) : sans lui, un producteur qui lève ne laisserait aucune
  trace. Mesuré en mémoire : 986 ns par aller-retour sans crochets, 989 ns avec les trois.
- **Bornes — un refus nommé, jamais une troncature.** Réponse de plus de **1 Mio** de JSON :
  erreur `-32010` (`"result too large"`, `data: { bytes, max }`), et l'invite nomme la commande
  CLI équivalente (`nodefony inspect <sujet> --json`). Requête bornée à **64 Kio** par le garde
  d'entrée. Repères mesurés : `env` 24 à 30 Kio, `inspect routes` 134 Kio (564 routes),
  `inspect config` 195 Kio.
- **Délai d'une requête en direct : 5 s**, passé par requête (le défaut du pair, 30 s, est celui
  d'un réseau).
- **Sérialisation : JSON, le défaut de Node.** `serialization: "advanced"` gagne 0,2 à 1,7 ms sur
  certaines réponses et en perd sur d'autres, contre un changement de sémantique pour les dix
  messages existants. Une trame JSON-RPC est du JSON par définition.
- **Ce que la voie coûte, mesuré** (IPC JSON, `JsonRpcPeer` des deux côtés, médiane / p95) :
  `env` 0,34 / 0,54 ms, `routes` 0,94 / 1,34 ms, `config` 2,9 / 3,6 ms — contre 1,4 s, 2,9 s et
  2,7 s en sous-processus. Le pair n'ajoute rien de mesurable à l'IPC nu (0,058 contre 0,060 ms
  à 200 o).
- **Repli par phase** — le superviseur connaît l'état de son enfant, il route sans l'interroger :

| État du serveur, vu du superviseur      | `command.execute`                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| en build, en démarrage, en rechargement | attente de `dev.ready`, bornée (10 s) et annulable (Ctrl+C) ; passé le délai → sous-processus                      |
| prêt (`dev.ready` reçu)                 | requête sur le pair ; `live: false` → sous-processus                                                               |
| meurt pendant la requête                | `dispose` → requête rejetée → sous-processus (une lecture se rejoue sans risque)                                   |
| `crashed`                               | sous-processus pour `env`, `doctor`, `card` ; `inspect` répond « l'application ne démarre pas — essayez `doctor` » |
| délai de 5 s expiré                     | `$/cancelRequest` émis ; l'onglet dit que le serveur n'a pas répondu, et la commande part en sous-processus        |
| réponse refusée pour sa taille          | message qui nomme la commande CLI équivalente ; jamais une réponse amputée                                         |

- Les LIGNES du journal ne passent toujours pas par l'IPC : la règle ci-dessus tient. Le flux
  du pair porte la sortie d'une COMMANDE, à la demande, jamais le journal du serveur.
- **Services portés par le superviseur (#692)** : le canal gagne `held-plan` (serveur →
  superviseur, l'état voulu des services d'un propriétaire), `held-plan-ack` et `held-state`
  (superviseur → serveur). Contrat, remparts et branchement d'un backend d'inférence :
  [ADR-0030](0030-services-portes-par-le-superviseur.md).
- **Signal d'arrêt capté (#1273)** : le canal gagne `signal` (serveur → superviseur), émis au
  premier `SIGINT`/`SIGTERM`/`SIGHUP`/`SIGQUIT` que la CLI capte
  (`src/nodefony/src/kernel/supervisorLink.ts#SupervisorLink.announceStopSignal`). Le serveur
  sort ensuite PROPREMENT, en `0` : sans l'annonce, le superviseur verrait une sortie
  ordinaire et masquerait qu'un autre process l'a arrêté. Le verdict nomme le signal, sans
  relance (`src/nodefony/src/service/dev/crashVerdict.ts#crashVerdict`). Le code de sortie ne
  change pas : en production, `0` après un `SIGTERM` reste un arrêt réussi.

**Amendement #538 — une seconde action, `command.complete` (Tab).** Le manifeste ne connaît
que des noms d'options et de sous-commandes ; les VALEURS que seule l'application qui tourne sait
nommer (`/nodefony env NF_<Tab>` → les variables qu'elle déclare et que le serveur a lues) se
demandent au serveur. Forme de `textDocument/completion` (LSP 3.17), réduite à une ligne
d'invite : `{ command, arguments }` — le dernier argument est le mot en cours, vide après un blanc —
rend `{ live: true, items: { label, detail? }[] }` ou `{ live: false }` (le `null` de LSP : le
manifeste suffit). Servie par la méthode FACULTATIVE `Command.complete(args, ctx)`, sur le modèle
de `readState` (`src/nodefony/src/command/Command.ts#Command.complete`), portée par l'exécuteur en
direct (`src/nodefony/src/kernel/supervisorLink.ts#LiveCommandExecutor`) : `Kernel.ts` n'a pas
bougé.

- **Délai 1 s** (`LIVE_COMPLETE_TIMEOUT_MS`) : Tab doit rester imperceptible ; `env` répond en ~12 ms.
- **Jamais d'attente de `dev.ready`** : serveur absent, en démarrage, en rechargement ou tombé →
  le manifeste seul, comme pour toute erreur ou tout délai
  (`src/nodefony/src/service/dev/liveRoute.ts#LiveCommandRoute.completer`).
- **Bornée des deux côtés** (`src/nodefony/src/service/dev/devChannel.ts#boundCompletionItems`) :
  200 propositions, un mot sans blanc, un détail de 80 caractères. Une liste coupée n'est pas
  marquée `isIncomplete` : chaque Tab redemande, et la bande filtre ce qu'elle a reçu.
- **Un `detail` ne porte jamais une valeur** : la bande s'affiche, et une capture la publie.

### 7. Une action d'invite — le contrat que partagent commandes et assistant

Posé par #538, figé ici pour que #539 ne le rouvre pas.

```typescript
interface IPromptAction {
  readonly id: string;
  matches(input: string): boolean;
  complete?(prefix: string): readonly string[] | Promise<readonly string[]>;
  run(input: string, io: IPromptIO, signal: AbortSignal): Promise<number>; // code de sortie
}
interface IPromptIO {
  write(text: string, stream?: "out" | "err"): void; // vers l'historique, au fil de l'eau (jeton par jeton)
  confirm(request: IConfirmRequest): Promise<IConfirmDecision>;
  suspend<T>(task: () => Promise<T>): Promise<T>; // une commande interactive prend le terminal
  ask(question: IQuestion, signal: AbortSignal): Promise<IQuestionOutcome>; // la question d'une commande, dans son onglet
  readonly columns: number;
}
interface IConfirmRequest {
  readonly title: string;
  readonly detail?: string;
  readonly action?: {
    tool: string;
    arguments: Readonly<Record<string, unknown>>;
  };
  readonly risk: "read" | "write" | "destructive";
}
interface IConfirmDecision {
  readonly action: "accept" | "decline" | "cancel"; // même triplet que l'elicitation MCP
  readonly id: string;
  readonly at: number;
}
```

- `decline` est rendu au modèle ; `cancel` arrête le tour. Une approbation ne vaut que pour
  l'appel qu'elle accompagne, jamais « pour la session ».
- **Une commande commence par `/`** (`/help`, `/quit`), à la manière de Claude Code : une saisie
  sans préfixe n'est pas une commande, elle reste libre pour l'assistant (#539), et l'invite le
  dit au lieu de deviner (`src/nodefony/src/service/dev/promptAction.ts#describeUnmatchedInput`).
- Implémentations : **verbes du superviseur** (`/status`, `/restart` ou `/reboot`, `/debug` —
  relance en débogage, cf §10 —, `/clear`,
  `/close` — ferme l'onglet d'une commande finie ou un panneau —, `/help`, `/quit` ou `/exit` —
  tout arrêter, serveur et superviseur — `src/nodefony/src/service/dev/promptAction.ts#SUPERVISOR_VERBS`) et **commandes
  du CLI** (`nodefony <cmd>` en sous-processus, complétion par `readCliManifest` /
  `computeCompletions`, `src/nodefony/src/cli/completion.ts#readCliManifest` et `src/nodefony/src/cli/completion.ts#computeCompletions`) en #538,
  **lignes du shell** (`!<ligne>`, `src/nodefony/src/service/dev/promptAction.ts#shellLineAction`) en #538 ;
  **assistant** en #539.

**Amendement #538 — une proposition de Tab peut porter un détail.** `complete` rend des
`PromptCompletion` : une chaîne, ou `{ text, detail }` que la bande montre en colonne à côté du
mot (« posée », « absente — requise »)
(`src/nodefony/src/service/dev/promptAction.ts#IPromptCompletion`). Élargissement COMPATIBLE :
une action qui rend des chaînes n'a rien à changer, #539 compris.

**Amendement #538 (lot 3) — trois voies d'exécution, la voie en direct CONSTATÉE.**
`IPromptAction` et `IPromptIO` ne bougent pas. Mesuré : `npx nodefony inspect routes --json`
prend 2,9 s, `inspect config --json` 2,7 s, `env --json` 1,4 s (médianes de 5) ; par le canal
(§6) : 0,94 ms, 2,9 ms, 0,34 ms. Le sous-processus ne peut être que le REPLI.

**En clair.** Une commande ne DIT pas où elle doit tourner : on le CONSTATE. Elle sait répondre
en mémoire si elle a une méthode `readState()`. Le superviseur demande donc toujours d'abord au
serveur (« exécute `env` »). Si elle a un `readState()` qui accepte ces arguments, la réponse
revient en une milliseconde. Sinon, le serveur répond « pas en direct », et la commande part en
sous-processus comme avant. Le « non » coûte un aller-retour (0,06 ms), contre 1,4 à 2,9 s de
lancement. Ne se déclare que ce qui ne se constate pas : le REFUS (`prompt: "refuse"`) — on sait
d'avance qu'une commande de cycle de vie ne doit jamais partir de l'invite —, et le BESOIN de
l'application démarrée (`prompt: "requires-app"`) — son sous-processus la boote, donc un serveur en
crash répond « l'application ne démarre pas — essayez doctor » au lieu de rejouer le même boot
(`src/nodefony/src/service/dev/liveRoute.ts#LiveCommandRoute`). `inspect` le déclare ; `env`,
`doctor` et `card` répondent sans l'application et ne déclarent rien.

| Voie                             | Pour                                                                                                                   | Comment                                                                                                                        |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| en direct (noyau du serveur)     | LECTURES de l'état vivant : `env` (pilote), `inspect <sujet>`, puis toute commande qui fournit `readState()`           | `command.execute` sur `JsonRpcPeer` (§6) ; réponse `live: false` → sous-processus                                              |
| dans le superviseur              | verbes (`status` depuis l'état qu'il tient, `restart`, `clear`, `close`, `help`, `quit`), menu `/nodefony`, complétion | modèle pur du menu `src/nodefony/src/cli/startMenu.ts#buildStartMenu`, rendu en bande (§11) ; complétion sur `readCliManifest` |
| sous-processus (repli universel) | écrit ou génère, long ou lourd, serveur absent ou en crash, toute commande sans `readState()`                          | tubes vers un onglet `run:<n>` ; `AbortSignal` → arbre tué par `devProcess.ts#signalProcessGroup`                              |

- **Aucun champ `execution` au manifeste.** Le déclarer aurait doublé un fait que le serveur
  connaît, et l'aurait faussé : la voie dépend des ARGUMENTS, pas de la commande (`env --example`
  écrit un fichier, `inspect` sans sujet pose une question, `doctor` n'est vivant qu'avec
  `--live`). C'est `readState()` qui tranche, argument par argument.
- **Le contrat d'une commande servie en direct** — dans `src/nodefony/src/command/` :

```typescript
/** Ce qu'une commande rend SANS sortie standard, sans `terminate`, sans `process.exitCode`. */
export interface ICommandResult {
  /** Code de sortie : celui que rend la CLI, et que l'invite range dans l'historique. */
  readonly code: number;
  /** Au moins une part `text` ; une part `data` s'y ajoute quand une surface sait la dessiner (§6). */
  readonly parts: readonly RpcPart[];
}

/** Ce que reçoit `readState()`. */
export interface IReadStateContext {
  /** Largeur à laquelle rendre la part `text`. */
  readonly columns: number;
  /** Au nom de QUI la commande lit : l'opérateur du terminal, ou le porteur d'un jeton. */
  readonly caller: IAdminCaller;
  /** Abandonné par Ctrl+C dans l'invite (`$/cancelRequest`), ou quand le superviseur disparaît. */
  readonly signal: AbortSignal;
  /** Émet une étape (`$/progress`) ; sans flux demandé par l'appelant, ne fait rien. */
  progress(update: IRpcProgressUpdate): boolean;
}

// Sur `Command`, FACULTATIF. `null` : pas en direct pour CES arguments.
readState?(args: readonly string[], ctx: IReadStateContext): Promise<ICommandResult | null>;
```

- **Un producteur, plusieurs surfaces.** Une commande à `readState()` n'a pas deux implémentations.
  Son `generate()` appelle `readState()` (largeur du terminal), écrit les parts `text`, pose le code
  de sortie, puis `terminate`. La CLI et l'invite ne peuvent donc pas rendre deux verdicts pour
  la même donnée. La CLI reste autonome : `nodefony env` répond quand l'application ne démarre
  pas, le direct est une seconde voie vers le même producteur.

| Surface           | Transport                       | Ce qui appelle `readState()`      |
| ----------------- | ------------------------------- | --------------------------------- |
| CLI, texte        | aucun — même processus          | `generate()`                      |
| invite, en direct | `JsonRpcPeer` sur l'IPC (§6)    | `command.execute` dans le serveur |
| invite, repli     | sous-processus, tubes           | la CLI elle-même                  |
| porte MCP         | un outil par commande           | `commandTools.ts#commandMcpTools` |
| A2A, plus tard    | son protocole, traduit en parts | le même `readState()`             |

- **Ce qu'une surface distante change.** Chaque surface dit QUI demande (`ctx.caller`) : le
  terminal et l'invite sont l'opérateur local, la porte MCP est le porteur du jeton, jugé sur ses
  propres rôles. La cause technique d'une panne n'est rendue qu'à l'opérateur local. Une commande
  à `prompt: "refuse"` ou `agentTool: false` n'est jamais un outil.

- **Pourquoi ce nom.** La voie se constate à la PRÉSENCE de la méthode : un nom court et courant
  ferait appeler, dans le serveur vivant, une méthode écrite pour autre chose. Constaté au code :
  les commandes de migration de Drizzle ont déjà `report()` et `respond()`
  (`src/packages/@nodefony/drizzle/nodefony/command/migrateShared.ts`). `readState` dit le contrat
  — LIRE l'état de l'application, vivant dans le serveur ou sur le disque depuis le shell — sans
  évoquer une base de données, comme le ferait `query`, ni un transport, comme `ipcQuery`.
  TypeScript strict signale encore une méthode homonyme incompatible avec la signature de la
  classe de base.
- **`readState()` ne fait que LIRE.** « Lecture seule » ne se prouve pas par un test : c'est une
  convention, écrite dans le TSDoc de `readState`. La porte MCP la PUBLIE (`readOnlyHint: true`) :
  un agent, même sans humain devant lui, appelle l'outil sans demander. Y manquer n'est donc plus
  une faute de style, c'est une écriture non confirmée. Ce qui se prouve : sortie standard intacte,
  `process.exitCode` et `kernel.command` inchangés, `terminate` jamais appelé, résultat
  sérialisable et sous la borne de 1 Mio, et `generate()` qui imprime exactement les parts
  `text` de `readState()`.
- **`env` en direct rend ce que le SERVEUR a lu**, pas le disque d'aujourd'hui — c'est tout son
  intérêt : `devWatch.ts#isIgnoredWatchPath` ignore les fichiers non `.ts`, donc modifier
  `.env` ne relance rien, et le serveur garde en silence ce qu'il a lu au démarrage. Le
  producteur pur `src/nodefony/src/cli/envReport.ts#buildEnvReport` reçoit le `process.env` du
  serveur. `src/nodefony/src/cli/env.ts#buildProjectEnvReport` ne convient pas tel quel : il
  relit l'environnement sur le disque (`appEnvironment(root)`).
- **Le gabarit de commande** (`nodefony create command`,
  `src/nodefony/templates/command/nodefony/command/__NAME__.ts.tpl`) ne pose PAS de `readState()`
  par défaut : une commande générée qui écrit tournerait dans le serveur vivant. La variante
  `readState` en lecture seule se demande explicitement au générateur (`--read-state`), et le banc
  devkit la compile et l'exécute (`nodefony-devkit-bench`). Le serveur la retrouve par
  `CliKernel.findCommand` : une commande de module n'est rangée que dans `Module.commands` et
  dans commander, jamais dans `cli.commands`.
- **Jamais `Command.generate()` dans le serveur vivant.** Les bloqueurs sont ceux du CADRE, pas
  du calcul : `terminate()` tuerait le serveur (`src/nodefony/src/kernel/commands/InspectCommand.ts#Inspect.generate`),
  `process.exitCode` est global, `kernel.command` est écrasé (`src/nodefony/src/command/Command.ts#Command.run`),
  la sortie va sur `process.stdout`, `process.argv` est partagé, l'exécution s'accroche à une
  phase de boot déjà passée.
- **Le superviseur ne sert pas ces lectures lui-même** : son noyau est parqué avant le chargement
  des modules (`src/nodefony/src/kernel/commands/DevCommand.ts#Dev.onKernelStart`) — ni modules,
  ni conteneur.
- **Le cycle de vie n'est jamais lancé depuis l'invite** (`development`, `stop`, `production`…) :
  il tuerait le superviseur ou son serveur. Le refus nomme le verbe équivalent ; il se déclare
  sur la commande (`prompt: "refuse"`, publié au manifeste), jamais dans une liste écrite à la
  main — gate `src/nodefony/src/tests/promptRefusal.test.ts`.
- **La complétion s'affiche en bande** (§11), pas par une bibliothèque d'invite
  qui prendrait l'entrée et la sortie standard.
- **Une commande du CLI se trouve par son seul nom** : `/cre` propose `/nodefony create`, et
  la choisir écrit la ligne ENTIÈRE — l'aiguillage reste au préfixe, `/create` tapé seul n'est
  pas une commande. Une règle pour le filtre de la bande ET pour Entrée
  (`src/nodefony/src/service/dev/devMenuBand.ts#prolongs`).
- **Une question prend la place de la ligne d'édition de son onglet** (lot 2b-2) — celle d'une
  commande en sous-processus comme `confirm`. La commande n'a pas de terminal : sa porte `ask()`
  envoie la question par un canal IPC propre au lancement (4ᵉ descripteur, `NF_DEV_PROMPT` = pid du superviseur, comparé au parent,
  messages `question`/`answer` du canal `nf-dev`) ; le superviseur la fait tourner par le moteur
  unique (`src/nodefony/src/cli/question.ts#handleQuestion`) et ne rend que la réponse, que la
  commande REVALIDE (`src/nodefony/src/cli/question.ts#checkAnswer`). Onglet quitté : la question
  attend, l'onglet porte un `?`. Échap ou Ctrl+C l'annulent, la commande sort en 130. Un secret ne
  s'écrit ni à l'écran (`•`), ni au journal, ni dans l'historique de l'invite. Ce qui arrive du
  canal est relu avant d'être dessiné (`src/nodefony/src/cli/questionWire.ts#isWireQuestion` :
  bornes, aucun caractère de contrôle, motif compilable).
- **Une commande lancée pendant le build ATTEND sa fin**, son onglet déjà ouvert (« attend la fin
  du build… ») : partie plus tôt, elle chargerait un `dist` à moitié écrit. Elle part dès que le
  build réussit, sans attendre que le serveur soit prêt — un rechargement qui plante (migration
  manquante) bloquerait sinon la commande même qui le répare. Build en échec : elle ne part pas,
  l'onglet dit « non lancée » (127). Ctrl+C pendant l'attente l'interrompt (130). Le signal est
  explicite (`src/nodefony/src/service/dev/DevTerminal.ts#DevTerminal.setPhase`, option
  `buildFailed`) ; la limite des onglets `run` borne l'attente.
- **Une ligne `!<ligne>` part au shell de l'utilisateur**, telle que tapée, dans son onglet
  `run` titré par le premier mot (sans son chemin) — la limite des onglets est commune avec les
  commandes du CLI. Shell : `$SHELL -c` (repli `/bin/sh`) sous macOS et Linux, celui du système
  sous Windows (`cmd.exe`) par l'option `shell` de `spawn`
  (`src/nodefony/src/service/dev/promptLaunch.ts#promptShell`). Même lanceur que les commandes
  (`src/nodefony/src/service/dev/promptLaunch.ts#launchPromptCommand`) : tubes, entrée fermée,
  arbre tué par Ctrl+C (130), même ligne de fin, secret masqué dans l'écho et refusé par
  l'historique. Deux écarts voulus : **aucun canal des questions** — tout `node` lancé par le
  shell en hériterait —, et **ni attente du build ni rechargement différé** : la ligne ne lit pas
  le `dist`, et une ligne longue (`!tail -f`) gèlerait sinon tout rechargement.
- **Une ligne `/term <ligne>` prend le terminal** — éditeur, `npm init`, `git add -p` : même
  shell qu'une ligne `!`, mais le terminal PRÊTÉ (`suspend`), entrée comprise
  (`src/nodefony/src/service/dev/promptLaunch.ts#launchInTerminal`). L'enfant n'est PAS
  détaché : seul le groupe de premier plan lit le clavier sans `SIGTTIN`, et Ctrl+C lui vient du
  terminal ; le superviseur, qui le reçoit aussi, absorbe `SIGINT` et `SIGQUIT` le temps du prêt
  (`src/nodefony/src/service/dev/shutdownSignals.ts#installShutdownSignals`, option `absorb`) —
  `SIGTERM` et `SIGHUP` arrêtent toujours. Pas d'onglet : la sortie va au vrai terminal, l'issue
  s'écrit dans l'onglet d'où la ligne est partie. Sous Windows, la console livre Ctrl+C à tous
  les processus qui la partagent, serveur compris : l'aide le dit.
  **Pourquoi pas un onglet** : il faudrait `node-pty`, module
  NATIF, en dépendance de tout projet — ce qui casse l'installation sur un poste sans
  compilateur, Windows d'entreprise en tête ; un émulateur rend moins que le vrai terminal
  (couleurs, souris, images) ; et un programme qui veut TOUTES les touches exige un préfixe
  pour sortir de son onglet. Le contrat `suspend` n'en est pas fermé : un onglet pourra
  s'ajouter là où `node-pty` est CONSTATÉ présent, le prêt restant le repli.
- **Une ligne `&<filtre>` filtre le journal de l'onglet affiché (#1059)** — `&vite -route`,
  repris du `&motif` de `less`, parce que `/` appartient aux commandes. Ce n'est pas une
  action : rien ne se lance, rien ne s'écrit dans le journal qu'on filtre, mais la ligne entre
  à l'historique (↑ la rappelle). Grammaire : termes tous exigés, `-terme` exclu, `/motif/`
  expression régulière ; **casse intelligente** — une majuscule rend la casse exacte, donc
  `&ERROR` vise la colonne de niveau et laisse les routes `…/error` que `&error` attrape
  (`src/nodefony/src/service/dev/devLogFilter.ts#parseLogFilter`). `&` seul retire le filtre.
  Le filtre porte sur le TEXTE affiché, couleurs et liens retirés
  (`src/nodefony/src/runtime/textWidth.ts#visibleText`) : l'écran ne garde ni niveau ni
  module par ligne. Il n'agit que sur l'affichage : l'onglet lit son historique à travers une
  vue qui ne retient que des numéros
  (`src/nodefony/src/service/dev/devLogFilter.ts#FilteredTranscript`), et le retirer rend
  tout. L'onglet le dit dans son titre (`serveur ⧩ vite`) et la barre donne le compte, ou dit
  qu'aucune ligne ne passe. **Ctrl+F sur une invite VIDE** ouvre la même chose en bande,
  appliquée à chaque touche (`src/nodefony/src/service/dev/devLogFilterBand.ts#LogFilterBand`) :
  Entrée garde, Échap rend le filtre d'avant. Sur une saisie non vide, Ctrl+F reste « caractère
  suivant », la convention readline — la règle de Ctrl+D, qui efface ou arrête selon la saisie.
  Filtrer par niveau ou par module, depuis le journal structuré (`logs/search`), est un autre
  geste : il interroge le serveur, celui-ci ne coûte rien.

### 8. L'assistant : un client de l'application, jamais un passe-droit

- **Inférence** : un backend externe supervisé —
  [ADR-0004](0004-inference-llm-backend-supervise.md), jamais dans le processus du superviseur.
  Aucun fournisseur de modèle n'est encore branché sur l'invite : #539 dépend
  de l'audit d'état de l'art ([#245](https://github.com/nodefony/nodefony-core/issues/245)) et
  d'un fournisseur réel ([#246](https://github.com/nodefony/nodefony-core/issues/246)).
- **Boucle d'outils** : elle vit dans un worker et appelle les outils par la porte MCP de
  l'application ([ADR-0033](0033-hote-d-agents-normes-comme-frontieres.md) D9) ; la fonction d'appel
  de D1 ne sert que les agents hébergés DANS le serveur. Le moteur est choisi dans #539 ; le moteur propre du framework reste au
  jalon 12 ([#1064](https://github.com/nodefony/nodefony-core/issues/1064), ADR-0033 D8) — jamais une boucle propre au superviseur, qui
  deviendrait un second moteur d'agent. Le **foyer** de la boucle est tranché par
  l'ADR-0033 D9 : un worker porté par le superviseur, client MCP de l'application. Le compromis
  était : dans le superviseur (hôte), la conversation survit aux rechargements que l'agent
  provoque lui-même (auto-développement, livre blanc §6.6), mais sans conteneur, sans syslog ni
  RBAC propres ; dans le serveur, tout cela existe, mais l'état meurt à chaque rechargement.
- **Outils** : ceux du serveur MCP de l'application (`POST /nodefony/mcp`,
  `src/packages/@nodefony/devkit/nodefony/controllers/McpController.ts#McpController.mcp`) — les MÊMES qu'un
  agent externe, soumis au même RBAC. Aucun outil propre à l'invite.
- **Confirmation** : pour tout outil dont `annotations.readOnlyHint !== true`. La définition d'outil du dépôt le porte
  (`IMcpTool`, `src/nodefony/src/types/IMcpTool.ts#IMcpTool`) et l'émet dans `tools/list`
  ([#540](https://github.com/nodefony/nodefony-core/issues/540)) — sans lui, les défauts de la spécification rendent tout outil
  destructif. Les annotations d'un serveur local de l'application sont tenues pour fiables ;
  celles d'un serveur tiers, non.
- **Audit** : l'`id` de la décision voyage dans `tools/call._meta` ; c'est le SERVEUR qui
  journalise l'appel et la décision (syslog, RBAC) — une piste d'audit, un seul endroit.
- **Contexte** : d'abord les journaux STRUCTURÉS et déjà expurgés des secrets, par le plan
  d'administration (`logs/search`, `src/packages/@nodefony/framework/nodefony/src/SyslogAdminApi.ts#createSyslogAdminApi`) ;
  ensuite l'historique de l'écran, réduit aux sources `user` / `command` / `assistant` et à N
  lignes du serveur, borné. L'écran brut ne passe par aucun gestionnaire qui expurge.
- **Souveraineté** (livre blanc §3.1) : aucun envoi de contexte à un fournisseur `mode: "cloud"`
  sans confirmation explicite.
- **Garde-fous chiffrés** du livre blanc (§3.4) : plafonds de jetons et de durée, annulation par
  Ctrl+C (`AbortSignal`).

**Amendement #903 (D6, D7).**

- **D7 — foyer : le superviseur, dans un worker** (ADR-0033 D9). L'agent de développement survit
  aux rechargements sans tourner sur la boucle qui dessine le Deck. Rien dans le socle (§11) ne doit lui fermer la porte : ses
  flux sont des canaux `agent:<id>`, sa conversation une vue, ses confirmations une bande.
- **D6 — une boucle d'événements partagée.** Relais des enfants, rendu et affichage des réponses
  tournent sur la MÊME boucle ; la boucle de l'agent a la sienne, dans son worker (ADR-0033 D9). Le rendu y est donc un invité borné : régions sales
  seulement, image sautée quand le terminal ne suit pas (§9). Un worker de rendu n'est envisagé
  que si le banc de #896 le montre nécessaire.

### 9. Rendu borné, terminal toujours rendu propre

- Images regroupées (au plus une toutes les 16 ms), dessin différentiel, sortie synchronisée
  (`ESC[?2026h` … `l`) quand la sonde l'a vue. Remonté dans le journal, une rafale de lignes ne
  redessine que l'indicateur.
- **Une image = UNE écriture** sur le flux, curseur masqué pendant le dessin puis replacé (sur
  l'invite quand elle existe) : jamais d'image à moitié peinte entre deux appels système.
- **La largeur se compte en colonnes, pas en caractères** : un émoji ou un idéogramme occupe deux
  colonnes, un accent combiné zéro. `fitStatus` (`statusLine.ts`) compte aujourd'hui des unités
  de code — une ligne d'émojis s'y replie, et un effacement « en remontant » rate alors sa cible.
  Une fonction unique de largeur visible (graphèmes par `Intl.Segmenter`, table des caractères
  larges, séquences de contrôle exclues) sert la barre, le repli à la largeur et le curseur de
  l'invite.
- **Redimensionnement** : regroupé comme une image, il invalide les hauteurs mémoïsées et redessine
  tout ; la fenêtre reste ancrée sur la même entrée (`seq`), pas sur le même numéro de ligne.
- **Écran effacé sans nous** (#1386) : le terminal peut vider l'écran sans le dire (⌘K sous
  Terminal.app, aller-retour de taille que Node ne signale pas), et le dessin par différence ne
  rendrait alors que les lignes qui changent. L'image entière est réécrite, sans vider l'écran, sur
  Ctrl+L, sur chaque `SIGWINCH`, et au premier geste après deux secondes sans geste. Aucun minuteur :
  un terminal qu'on ne touche pas ne paie rien.
- Tout mode posé à l'entrée est coupé à la sortie — souris comprise, et même s'il n'a pas été
  posé : couper un mode absent est sans effet, en oublier un laisse le shell recevoir des
  séquences à chaque clic.
- Restauration sur TOUS les chemins — sortie normale, `SIGINT`/`SIGTERM`/`SIGHUP`,
  `uncaughtException`, `exit` — par le protocole unique (§5). Seul `kill -9` laisse un terminal à
  `reset` : c'est la raison d'être de la surface `inline`.
- Le verdict de crash du serveur s'arme sur l'évènement `close` de l'enfant (émis après la fin de
  ses flux), plus sur `exit` (`onProcessEnded`, `devProcess.ts#onProcessEnded`, partagé avec les hôtes portés) : sinon la pile d'un crash
  au démarrage arrive après le message, ou se perd.

**Amendement #903 (D2, D6) — différencier par segment, défiler par le terminal, sauter une
image.**

- **Diff par SEGMENT de ligne** : (ligne, colonne, texte rembourré à la largeur de la région).
  `ESC[K` n'est émis que si la région touche le bord droit ; à côté d'un volet voisin, le
  rembourrage par espaces le remplace. Une ligne inchangée se compare par IDENTITÉ de chaîne,
  grâce au cache de repli (§3), sans la reconstruire.
- **Défilement confié au terminal en rafale** : quand le journal est au direct et que N lignes
  arrivent, la région du journal défile de N lignes par `SU` (`CSI N S`) et seules les lignes
  neuves s'écrivent, au lieu de réécrire tout l'écran à chaque image. `SU` agit sur la zone de
  défilement : la région du journal y est bornée par `DECSTBM` (`CSI haut;bas r`), en plein écran
  SEULEMENT — l'écran alternatif n'a pas d'historique à vider, ce qui lève l'objection de #533
  (voir « Alternatives écartées »). Les marges sont remises (`CSI r`) à chaque image qui ne
  défile pas, et à la sortie par le protocole unique.
- **Livré à l'étape 6** (`devFrame.ts#diffFrameScrolled`) : le décalage se lit sur les origines
  (`seq`, colonne) de la ligne du haut, dans les deux sens — `SU` quand des lignes arrivent en
  direct, `SD` (`CSI N T`) quand on remonte d'une ligne. Le diff compare ensuite chaque ligne à
  ce que l'écran montre APRÈS le défilement : le choix du décalage ne joue que sur le coût, jamais
  sur l'exactitude, et il n'est retenu que s'il réécrit moins de lignes que sans lui. Attributs
  remis (`CSI 0 m`) avant `SU`, pour que les lignes libérées prennent le fond par défaut ; marges
  posées et remises DANS la même écriture, donc aucun état laissé au terminal entre deux images.
  Le mode se choisit par `paint` (`"scroll"` par défaut, `"diff"`, `"full"` pour le garde-fou
  ConPTY de D3). Mesuré au banc de #896 (rafale de 4 lignes par image, 7 tours entrelacés) :
  3 300 → 439 octets par image, temps d'image −14 à −16 %. Le même scénario rejoué en `scroll` et
  en `diff` donne le même écran xterm.js à chaque image (`devTerminalFullscreen.test.ts`).
- **Limite constatée de la norme** : `DECSTBM` ne borne que des lignes. Deux volets CÔTE À CÔTE
  exigeraient des marges gauche/droite (`DECSLRM`, sous le mode `DECLRMM`), dont la prise en
  charge par les terminaux visés n'est pas relevée. Tant qu'elle ne l'est pas, des volets côte à
  côte se différencient par segment, sans `SU` ; des volets EMPILÉS gardent `SU`.
- **Diff par cellule** (`Uint32Array`, double tampon — le patron de ratatui, bubbletea v2,
  notcurses) : gardé SEULEMENT s'il gagne en A/B sur le banc de #896, petite charge comprise.
- **Image sautée sous contre-pression** : quand `write` rend `false`, aucune image ne part avant
  `drain` ; les mutations continuent de marquer leurs régions, et l'image suivante les rend
  toutes. Un seul écouteur `drain` en vol, retiré à `close`. C'est ce qui garde le relais des
  enfants et l'agent (D6) vivants sous SSH ou sous Windows. Livré à l'étape 6
  (`DevTerminal.ts#DevTerminal.#drawFrame`) : l'image qui remplit le tampon part quand même (le
  diff suivant se compare à elle), puis `#scheduleFrame` ne programme plus rien jusqu'à `drain`.
  L'image d'après se calcule depuis le modèle, donc elle rend tout ce qui a changé entre-temps,
  sans file d'attente. Un flux sans `once` (un test) ne retient jamais d'image.
- **Régions sales** (§11) : une image ne recalcule que les régions marquées. Une graduation de la
  barre ne replie pas le journal ; une touche sans effet ne rebâtit rien. **Mesuré à l'étape 7,
  non retenu pour le journal** : sur le banc de #896, une graduation de la barre coûtait 241 µs,
  dont ~6 % hors de la barre (journal compris, ~13 µs) — le repli du journal est déjà en cache
  par vue. Ce qui coûtait, c'était la barre elle-même : elle se recompose à chaque graduation (ses
  chiffres changent) et remesurait toutes ses lignes. La région sale s'applique donc À LA LIGNE de
  la barre (`devFrame.ts#StatusBarCache.fittedLine`) : une ligne recomposée à l'identique, à la
  même largeur, reprend sa version bornée sans être remesurée — le filet et la marque, presque
  tout en non-ASCII, ne repassent plus par le segmenteur. Graduation −53 % (A/B entrelacé, 5
  manches), octets inchangés.
- **Largeur** : la fonction unique de largeur reste la seule règle, mais compte d'abord le
  préfixe ASCII sans segmenteur et saute les séquences de contrôle sans allouer ; le découpage
  en graphèmes ne sert qu'au-delà. Gardé seulement si le banc de #896 le montre. **Livré à
  l'étape 7** (`textWidth.ts#runWidth`) : dans une tranche mêlée, l'ASCII imprimable compte une
  colonne sans segmenteur et seuls les morceaux non ASCII sont découpés — chacun avec l'ASCII qui
  le suit, car un caractère préfixe (Unicode `Prepend`) s'y soude. Même résultat que le découpage
  entier, prouvé sur 20 000 textes tirés d'un alphabet piégé. Image d'une rafale −17 % à −26 %.

### 10. Hors du rendu humain, rien ne change

`plain` (agent sans terminal), `json`, `--debug`, production : ni plein écran, ni invite, ni
transit de la sortie. `--no-watch` : pas de superviseur, le serveur dessine sa barre comme
aujourd'hui (§1).

**Pourquoi `--debug` reste hors du terminal.** Trois raisons, chacune suffisante :

- **Le contrat de `--debug` est le journal BRUT, rien de caché** — chaque ligne, dans l'ordre,
  telle qu'émise. Le terminal, lui, transforme ce qu'il montre : il met le journal en sourdine
  pendant le démarrage (`BootReporter`), redessine par image et efface des lignes, superpose la
  barre d'état, et ne garde qu'un historique borné (10 000 entrées ou 8 Mio, éviction par la
  tête, §3). On ne débogue pas sur une sortie retouchée.
- **C'est la porte de SECOURS du terminal lui-même.** Quand le défaut est dans le rendu, dans
  le transit ou dans un crash survenu avant le verdict (§1), il faut une voie qui ne passe pas
  par le code soupçonné. Une porte de secours qui traverserait le terminal masquerait
  précisément les défauts du terminal.
- **Le périmètre de la bascule était borné** : #536 exigeait « `plain` et `--debug`
  inchangés », gardé par `src/nodefony/src/tests/startupScreen.test.ts`.

**Déboguer SANS quitter le Deck : le verbe `/debug` (#1057).** Il relance le serveur avec
`--debug --inspect` (journal au niveau DEBUG, débogueur sur `127.0.0.1:9229` rouvert à chaque
rechargement) ; tapé à nouveau, il revient au mode normal. La sortie TRANSITE par le Deck,
l'historique et l'invite restent — c'est un confort, pas la porte de secours, qui demeure
`--debug` tapé au shell. Le mode survit aux rechargements et aux reprises après crash ; une
relance refusée (rechargement en vol) ne bascule rien. Un lancement qui ouvre déjà un débogueur
(`nodefony debug`, `--inspect…`) garde le sien. Sous `-d`, rien ne s'anime, mais le bilan
part quand même au superviseur (`status-view`), sans quoi la barre resterait sur « démarrage » ;
il n'est jamais dessiné par le serveur lui-même. Code : `src/nodefony/src/service/dev/debugSession.ts#DebugSession`,
`src/nodefony/src/service/dev/BootReporter.ts#BootReporter.#sendStatus`.

### 11. Zone centrale à plusieurs vues (amendement #903)

Le socle sur lequel Vite (#692), l'invite (#538) et l'assistant (#539) se branchent — posé
AVANT eux, pour ne pas être repris.

**Canaux, vues, régions — trois niveaux, trois responsabilités.**

| Niveau | Ce qu'il porte                                                                     | Qui le possède                                        |
| ------ | ---------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Canal  | un anneau `DevTranscript`, un `seq` global, une ligne en cours par flux (§3)       | le superviseur — lu par le terminal, l'agent, Studio  |
| Vue    | { canaux, ancre, cache de repli, sélection, rendu de la ligne en cours } — légère  | le terminal ; deux vues peuvent montrer le même canal |
| Région | un rectangle de l'écran (ligne, colonne, largeur, hauteur) et son drapeau « sale » | la mise en page, recalculée à la taille ou à l'état   |

**Direction de travail — non figée, validée sur pièce au fil du développement** (maquette vue
par l'auteur, décisions N1 à N8 au ticket #903). L'écran partagé de la première version de ce
paragraphe est abandonné : **un onglet occupe TOUTE la zone centrale**, changer d'onglet la
remplace entière.

**Mise en page** : une fonction PURE `layout(taille, état) → régions`
(`src/nodefony/src/service/dev/devLayout.ts#layout`), rendant une liste PLATE de rectangles :
vue (la zone centrale), marge (1 ligne vide entre la vue et les onglets, présente seulement avec
la ligne d'onglets : le journal ne colle pas aux onglets), onglets (1 ligne), bande (menu, complétion, confirmation ; hauteur 0 si
absente, un tiers de l'écran au plus), invite, barre. Les onglets vivent **en bas, collés à
l'invite** : onglet actif, bande et invite forment un bloc — on voit à qui on parle. Quand la
hauteur manque, la priorité part du bas : barre, invite, bande, onglets, puis la marge, qui cède tant que
la vue n'a pas au moins une ligne ; la vue prend le reste.
Sans onglets ni bande, la mise en page rend exactement les trois zones d'aujourd'hui : c'est la
preuve d'équivalence de la refonte.

**Une vue lit UN OU PLUSIEURS canaux** (validé à l'étape 2) : ils sont fusionnés dans l'ordre des
numéros, sans copie (`src/nodefony/src/service/dev/devHistory.ts#MergedTranscript`), et un canal
ouvert plus tard entre de lui-même dans la vue qui le retient. La vue unique d'avant les onglets
lit tous les canaux — l'écran reste identique à l'octet près ; les onglets la scindent ensuite
(serveur : `server` + `supervisor` ; vite : `vite:*`).

**Une invite par onglet** : son préfixe, son brouillon, son historique, son menu ; changer
d'onglet garde le brouillon. Le résultat d'une commande s'affiche dans l'onglet où elle a été
tapée. **Plusieurs fenêtres ne vivent que DANS un onglet** : la vue reçoit son rectangle et des
coordonnées locales, et le découpe comme elle veut (un onglet de supervision à graphes) ; le
layout principal n'en sait rien. **Les onglets se créent et se détruisent à la volée** (un
sous-agent ouvre le sien) : `addView` rend sa poignée — `close`, qui libère aussi l'historique du
canal, et `finish`, qui marque l'issue ✓ / ✗ jusqu'à la fermeture.

**Trois contrats de branchement**, dans `src/nodefony/src/service/dev/` :

```typescript
interface IDevView {
  readonly id: string;
  readonly title: string; // l'onglet
  readonly channel: string;
  render(rect: IRegion): IViewFrame; // segments + origines (entrée, colonne) de chaque ligne
  handle?(event: InputEvent): boolean; // foyer local, coordonnées de la région
}
// addView(spec) rend sa poignée { finish, close } : qui crée l'onglet le détruit.
interface IDevBand {
  height(width: number): number; // lignes demandées à cette largeur, bornées par la mise en page
  render(rect: IRegion): readonly string[];
  handle(event: InputEvent): boolean; // modale : consomme tout ce qu'elle ne rend pas
}
// l'invite = une bande PERMANENTE : éditeur pur (tampon, curseur compté en graphèmes par la
// fonction de largeur, historique ↑/↓ quand elle a le focus, Ctrl+P / Ctrl+N toujours — §4)
```

- **Souris** : le test de région passe AVANT la chaîne de foyers (§4), et l'évènement arrive à
  la région en coordonnées LOCALES. Un clic ne traverse pas une bande ; un clic sur un onglet
  l'active — sélection et origines descendent dans la vue.
- **Défilement** : par vue, gardé quand on change d'onglet. Il lit la hauteur de la vue dans la
  mise en page mémorisée, sans rebâtir le modèle ; une touche qui ne défile pas ne coûte rien.
- **Changer d'onglet** : clic, `Alt+1` à `Alt+9` (`Ctrl+Tab` n'est pas transmis par la plupart
  des terminaux). Un onglet caché qui reçoit des lignes porte un compteur, rouge sur une erreur.
  `Alt` n'arrive que si le terminal envoie Échap pour Option — sous macOS, iTerm2 « Option = Esc+ »,
  Terminal.app « Utiliser Option comme touche méta », le terminal de VS Code
  `"terminal.integrated.macOptionIsMeta": true` ; le clic marche sans réglage (`--mouse`). Sur
  un clavier AZERTY, le geste dépend du terminal (l'aide le dit) :

  | Terminal             | Onglet 1 · onglet 2            | Ce que le terminal envoie               |
  | -------------------- | ------------------------------ | --------------------------------------- |
  | Terminal.app, iTerm2 | Maj+Option+1 · Maj+Option+2    | `ESC 1` : le caractère tapé             |
  | VS Code              | Option+1 · Option+2 (sans Maj) | `ESC 1` : la POSITION sur un clavier US |

  Sous VS Code, Maj+Option+2 à 9 arrivent en `ESC @` à `ESC (` (le chiffre avec Maj sur un
  clavier américain), qui valent aussi Alt+2 à Alt+9 (`DevTerminal.ts#tabRank`) ; Maj+Option+1
  y tape `´`, un caractère du clavier français que macOS rend avant toute traduction — jamais pris
  pour un onglet, il appartient à l'invite. Ces symboles ne valent un rang que sous un terminal
  qui se DÉCLARE VS Code (`TERM_PROGRAM=vscode`, `devTerminalSetup.ts#translatesByUsKeyPosition`) :
  ailleurs ce sont les touches d'un autre clavier — sous Terminal.app, Option+1 d'un AZERTY
  envoie `ESC &`, qui menait au septième onglet.

- **Onglets livrés à l'étape 3** : un onglet est une DONNÉE (`devView.ts#DevView` : son filtre de
  canaux, sa position de lecture, sa page propre, son cache de repli, ce qu'il n'a pas montré),
  jamais une sous-classe. `serveur` est le complément de `vite` (`vite:*`) : aucun canal ne reste
  sans onglet. La ligne d'onglets n'apparaît que quand un second onglet a quelque chose à montrer —
  sans Vite, l'écran reste celui d'une seule vue. La page propre d'`ESC[2J` et l'indicateur du
  superviseur restent dans l'onglet `serveur` ; changer d'onglet efface la sélection.
- **Onglets à la volée livrés à l'étape 4** (`DevTerminal.ts#DevTerminal.addView`) : un onglet
  ouvert par un producteur paraît dès l'ouverture, même vide, et prend ses canaux à `serveur`,
  devenu le complément de TOUS les autres onglets. Sa poignée rend `finish` (✓ / ✗ après le
  titre) et `close` (retour à `serveur` s'il était à l'écran, historique de ses canaux libéré).
  Une poignée plutôt que la seule fermeture : l'issue appartient à qui a ouvert l'onglet, sans
  chercher l'onglet par son identifiant. Trop d'onglets pour la largeur : une fenêtre autour de
  l'actif, bordée de `‹ +3` / `+2 ›` — un clic sur la marque montre le voisin caché, et la
  marque passe au gras ou au rouge quand un onglet qu'elle cache a reçu des lignes ou une erreur.
- **Bande livrée à l'étape 4** (`devBand.ts#IDevBand`, `DevTerminal.ts#DevTerminal.openBand`) :
  entre la ligne d'onglets et l'invite, de la hauteur qu'elle demande À CETTE LARGEUR (une bande
  se replie sur un écran étroit), bornée à un tiers de l'écran, complétée ou coupée à la hauteur
  donnée — le journal ne bouge pas d'une image à l'autre. La dernière ouverte reçoit le clavier
  avant le défilement ; ce qu'elle rend (`false`) continue la chaîne ; Ctrl+C et Ctrl+D ne lui
  parviennent jamais. La souris ne lui arrive que sur son rectangle, en coordonnées locales, et
  s'y arrête ; hors d'elle, elle atteint la vue. Premier usage : l'aide des gestes (`?` ou F1 ;
  `?`, `q`, Échap ou F1 la referment), qui laisse passer défilement et Alt+N. Avec l'invite
  (#538), `?` deviendra une frappe : F1 reste.
- **Régions sales** : chaque mutateur marque la sienne (§5) ; l'image ne rend que celles-là
  (§9).

**Matrice de défilement — chaque case est un scénario rejoué sur l'écran obtenu.** Banc sous
pseudo-terminal (`script`) et `@xterm/headless`, celui des Conséquences :

| Scénario                           | Ce qui doit tenir                                 |
| ---------------------------------- | ------------------------------------------------- |
| molette captée, et traduite (1007) | trois lignes par cran dans les deux régimes       |
| PgUp / PgDn / Début / Fin          | une page = la hauteur de la vue, pas de l'écran   |
| rafale pendant qu'on est remonté   | l'ancre (`seq`) ne bouge pas, l'indicateur compte |
| redimensionnement remonté          | même entrée en haut de la vue                     |
| glisser au bord                    | défile la vue qui porte la sélection              |
| crash pendant qu'on est remonté    | la pile reste lisible au retour au direct         |
| deux onglets défilés puis basculés | chacun retrouve sa position et son brouillon      |
| retour au direct                   | l'indicateur disparaît, `SU` reprend              |

Essais à la main, avec liste de contrôle : iTerm2, Terminal.app, tmux ; Windows Terminal à part.

## Conséquences

- Le serveur n'a plus de code de terminal partagé ; un seul écrivain rend l'écran prévisible.
- L'historique de l'écran devient une donnée : affichable, défilable, lisible par un modèle,
  publiable plus tard par lot à la demande.
- Le superviseur gagne une responsabilité (le terminal), isolée dans `DevTerminal`.
- Coût mémoire en développement : 8 Mio au plus pour l'historique.
- Souris captée, la copie lance un outil du système (`pbcopy`, `xclip`…) par sélection, avec un
  délai de 2 s ; aucun en rafale pendant le glisser. Le prix pour l'utilisateur : clic du milieu
  et menu du clic droit du terminal perdus, Ctrl+molette (zoom) avalé — d'où l'interrupteur dès
  le premier jour, et un défaut laissé au terminal.
- Une capacité de plus à prouver sur trois plateformes. La preuve automatique passe par la
  commande système `script` comme pseudo-terminal — aucun pseudo-terminal en Node pur sans
  dépendance native, et `node-pty` en est une — et par `@xterm/headless` (dépendance de
  développement, hors du paquet publié) comme émulateur qui rend l'écran obtenu. Deux grammaires
  de `script` coexistent (BSD sous macOS, util-linux sous Linux). Le banc vit dans
  `CliIntegration.test.ts`, déclaré comme décor (une absence se dit, elle ne se saute pas en
  silence) et joué sur les jobs Linux et macOS. Windows Terminal se vérifie à la main.
- **Amendement #903** — l'ordre des travaux devient une contrainte : banc et leviers à surface
  constante (#896, preuve d'équivalence ancien / nouveau rendu), PUIS Vite porté par le
  superviseur (#692, sa sortie entre d'abord dans l'historique unique), PUIS socle à plusieurs
  vues (#903, qui la range dans son canal), PUIS l'invite (#538). Chaque étape est prouvée à l'écran sur la matrice
  du §11 ; avec une seule vue, l'écran obtenu est identique à celui d'avant.
- Le plafond mémoire reste 8 Mio au total, quel que soit le nombre de canaux.
- Une seconde dépendance au terminal : `DECSTBM` + `SU` en plein écran. Leur restauration entre
  dans le protocole unique de sortie (§5, §9).

## Normes et antériorités

Le terminal n'a pas de norme d'application : ce qui fait foi, ce sont les séquences (ECMA-48,
la documentation des séquences de xterm, les extensions publiées) et ce que des projets mûrs ont
appris à leurs dépens. Relevé hors ligne : skill `nodefony-rfc`, `references/terminal/`.

| Source                                                                    | Ce que l'ADR reprend                                                   | Où il s'écarte, et pourquoi                                                     |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **ECMA-48** (`SU`, `CSI Pn S`) et **DEC** (`DECSTBM`, `DECSLRM`)          | défilement d'une région par le terminal, région bornée par `DECSTBM`   | pas de `DECSLRM` : prise en charge non relevée chez les terminaux visés (§9)    |
| **xterm ctlseqs** (modes 1000, 1002, 1006, 1007, 1049, `ESC[6n`, DECRQM)  | souris, défilement alterné, écran alternatif, sonde                    | jamais 1003 ni 1004 (§2)                                                        |
| **Sortie synchronisée** (mode 2026, contour-terminal/vt-extensions)       | une image encadrée quand la sonde l'a vu                               | jamais une condition du plein écran (§2)                                        |
| **Protocole clavier kitty** (`CSI u`, sondé par `CSI ? u`)                | Maj+Entrée (saut de ligne dans l'invite), le jour où #538 le demande   | pas encore décodé (`src/nodefony/src/service/dev/inputDecoder.ts#csiEvent`)     |
| **ratatui, bubbletea v2, opentui, notcurses**, plein écran de Claude Code | double tampon : seul ce qui change part au terminal                    | par segment de ligne d'abord, par cellule seulement si l'A/B gagne (§9)         |
| **Textual**                                                               | régions et segments immuables en cache                                 | liste plate de régions, pas d'arbre de composants                               |
| **Ink**                                                                   | rendu par ligne                                                        | aucune dépendance d'exécution (voir Alternatives)                               |
| **`!cmd` d'IPython, `:!cmd` de Vim, mode `!` de Claude Code**             | une ligne préfixée par `!` part au shell, telle que tapée              | son propre onglet, sans terminal : un programme interactif n'y a pas de clavier |
| **`&motif` de less ; `--smart-case` de ripgrep, `smartcase` de Vim**      | `&` filtre les lignes affichées ; une majuscule rend la casse exacte   | `-terme` exclut, là où less inverse par `&!` : `!` est le préfixe du shell      |
| **Claude Code sous Windows Terminal (ConPTY)**                            | repeinte complète, les écritures positionnées y laissant des fragments | — (repris tel quel, §2)                                                         |
| **string-width**                                                          | préfixe ASCII compté sans segmenteur, un seul `Intl.Segmenter`         | aucune dépendance : la règle est reprise dans `textWidth.ts`                    |

**Amendement #538 (lot 3) — le canal superviseur ⇄ serveur.** Il ne s'agit pas de MCP : l'enveloppe
est JSON-RPC 2.0, portée par notre `JsonRpcPeer`. LSP est l'antériorité la plus proche (JSON-RPC sur
un tube local, deux pairs symétriques) ; MCP et A2A ne fournissent que des formes de contenu.

| Source                                                                                     | Ce que l'ADR reprend                                                                                                                                                                                                           | Où il s'écarte, et pourquoi                                                                                                                                            |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **JSON-RPC 2.0** (§4 requête, §4.1 notification, §4.2 paramètres, §5 réponse, §5.1 erreur) | l'enveloppe : corrélation par `id`, notification sans `id`, une réponse par requête, `params` structuré, codes `-32601` / `-32603`, plage `-32000` à `-32099` pour `-32010`                                                    | pas de lot : le pair classe un tableau `invalid`, comme sur la socket. Le préfixe réservé de la norme est `rpc.` ; `$/` vient de LSP                                   |
| **LSP 3.17 — `$/cancelRequest`** (base protocol, « Cancellation Support »)                 | la notification `{ id }`, et « A request that got canceled still needs to return from the server and send a response back », avec `RequestCancelled` (`-32800`)                                                                | l'appelant n'attend pas cette réponse : il a déjà rejeté, il l'ignore                                                                                                  |
| **LSP 3.17 — `$/progress`** (« Progress Support »)                                         | `{ token, value }`, jeton entier ou chaîne, valide jusqu'à la réponse                                                                                                                                                          | le jeton voyage dans le champ frère `meta`, pas dans `params` (`workDoneToken`) ; il vaut l'`id` par défaut, là où LSP les distingue pour une progression hors requête |
| **LSP 3.17 — `$/` notifications**                                                          | « free to ignore the notification » ; une REQUÊTE `$/…` reçoit `-32601`                                                                                                                                                        | interceptées par le pair : elles n'atteignent jamais les écouteurs de l'application                                                                                    |
| **LSP 3.17 — `textDocument/completion`** (`CompletionItem`, `CompletionList`)              | `label` (le texte inséré) et `detail` (« additional information »), résultat `null` = rien à proposer — devenus `{ label, detail? }` et `live: false` de `command.complete` ; `isIncomplete` non repris (chaque Tab redemande) | —                                                                                                                                                                      |
| **LSP 3.17 — `workspace/executeCommand`**                                                  | une méthode générique, `{ command, arguments }`                                                                                                                                                                                | `columns` en plus ; la réponse est en parts typées, pas une valeur libre                                                                                               |
| **MCP 2026-07-28 — `tools/call`**                                                          | `name` + `arguments` → `content[]` typé ; une part `text` toujours présente                                                                                                                                                    | — (une porte MCP traduit `command.execute` champ pour champ)                                                                                                           |
| **MCP 2026-07-28 — délais** (`spec/basic/patterns/cancellation.mdx`)                       | délai configurable par requête ; un délai expiré annule la requête ; une progression ne repousse pas le délai                                                                                                                  | les NOMS de MCP (`notifications/cancelled`, `notifications/progress`) ne sont pas repris : MCP réserve l'annulation au client, notre pair est symétrique               |
| **A2A 1.0.1 — `Part`** (`a2a.proto`)                                                       | le contenu typé : `text`, `data` (valeur JSON), `raw` (octets en base64), `url`, avec `mediaType`                                                                                                                              | seuls `text` et `data` sont émis ; `raw` et `url` sont réservés (image, #539). Ni tâche ni message A2A : le canal n'emprunte que la part                               |
| **IPC de Node** (`child_process`, option `serialization`)                                  | `"json"`, le défaut                                                                                                                                                                                                            | `"advanced"` mesuré et écarté (§6) ; la valeur de retour de `send()` n'est pas un accusé d'émission (constaté, §6)                                                     |

## Alternatives écartées

| Alternative                                                           | Pourquoi non                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Zone de défilement `DECSTBM` sur l'écran PRINCIPAL                    | historique vidé, non tenue par Windows Terminal, terminal cassé au `kill -9` (essayé en #533). Amendement #903 : l'objection tient pour l'écran principal (`inline`) ; en plein écran, l'écran alternatif n'a pas d'historique, `DECSTBM` y borne la région du journal pour `SU` (§9)                                                                         |
| Un seul historique filtré par source                                  | `seq` contigus perdus, défilement et sélection uniques : deux vues ne défileraient pas indépendamment ; et un producteur neuf rouvrirait l'union des sources (§3)                                                                                                                                                                                             |
| Un arbre générique de mise en page                                    | une liste plate de régions suffit tant que les volets sont peu nombreux ; un arbre s'ajoutera sans changer les contrats de vue et de bande                                                                                                                                                                                                                    |
| Un diff par cellule d'emblée                                          | gardé seulement s'il gagne en A/B : le diff par segment comparé par identité peut suffire, à moindre coût mémoire                                                                                                                                                                                                                                             |
| `Command.generate()` dans le serveur vivant                           | `terminate()`, `process.exitCode`, `process.stdout`, `process.argv` et `kernel.command` partagés : la commande tuerait ou polluerait le serveur (§7)                                                                                                                                                                                                          |
| Une méthode par commande (`env.report`, `inspect.subject`)            | chaque commande neuve exigerait une méthode neuve ET sa correspondance dans chaque porte (MCP, A2A) ; LSP, MCP et A2A partagent la forme « commande + arguments → parts », que `command.execute` reprend (§6)                                                                                                                                                 |
| Les messages `command-request` / `command-result` / `command-cancel`  | réécrire à côté du pair JSON-RPC du cœur la corrélation, le délai, l'annulation et le flux qu'il porte déjà ; deux implémentations divergeraient (§6)                                                                                                                                                                                                         |
| Un champ `execution: "live" \| "local" \| "process"` déclaré          | double un fait que le serveur constate, et le fausse : la voie dépend des arguments (`env --example` écrit) ; `local` ne décrit aucune commande du CLI (§7)                                                                                                                                                                                                   |
| Les noms de MCP (`notifications/cancelled`, `notifications/progress`) | MCP réserve l'annulation au client ; un pair symétrique sur un tube local, c'est LSP                                                                                                                                                                                                                                                                          |
| Un pair JSON-RPC propre au canal de développement                     | une seconde copie de `JsonRpcPeer` ; l'annulation et le flux s'ajoutent AU pair, et la socket publique en profite (un `request` abandonné arrête le handler du serveur)                                                                                                                                                                                       |
| L'invite par `POST /nodefony/mcp`                                     | URL, TLS, jeton et pipeline HTTP pour une lecture locale ; c'est la voie de l'assistant, pas de l'invite                                                                                                                                                                                                                                                      |
| Un worker de rendu d'emblée                                           | une frontière de copie pour un rendu borné qui tient peut-être sur la boucle : seulement si le banc de #896 le montre                                                                                                                                                                                                                                         |
| Invite dans le serveur                                                | suspendu par `SIGTTIN` (groupe détaché)                                                                                                                                                                                                                                                                                                                       |
| Sonde par DECRQM du mode 1049                                         | extension que des terminaux capables d'écran alternatif n'implémentent pas : le plein écran ne s'allumerait jamais chez eux                                                                                                                                                                                                                                   |
| `node-pty`                                                            | dépendance native, compilée par plateforme — non justifiée pour relayer des tubes                                                                                                                                                                                                                                                                             |
| Ink / blessed                                                         | Ink embarque React ; blessed n'est plus maintenu ; quelques centaines de lignes maîtrisées valent mieux qu'une dépendance d'exécution                                                                                                                                                                                                                         |
| `node:readline` pour la saisie                                        | ne décode ni la molette ni le collage entre crochets ; suppose un flux de sortie à lui                                                                                                                                                                                                                                                                        |
| L'historique comme instance de `Syslog` (des `Pdu`)                   | l'écran porte la sortie BRUTE du serveur — journal formaté, `console.log`, pile d'un crash, bilan — qui n'a ni sévérité ni module ; la limitation de débit de `Syslog` jetterait une partie d'une rafale ; et le superviseur n'a pas de `Syslog`. Les journaux structurés restent dans `Syslog`, lus par le plan d'administration ; seul l'anneau est partagé |
| Un type `IStatusView` dédié à la barre                                | `IStartupView` est déjà plat et sérialisable : un second type dériverait                                                                                                                                                                                                                                                                                      |
| `confirm` booléen                                                     | perd qui a décidé, quand, et le refus motivé que l'elicitation MCP distingue de l'annulation ; changer la signature après #538 rouvrirait chaque action                                                                                                                                                                                                       |
| Une boucle d'agent écrite dans le superviseur                         | second moteur d'agent à côté de la fonction d'appel d'outils (ADR-0033 D1)                                                                                                                                                                                                                                                                                    |
| Une ligne de journal par message IPC                                  | un JSON par ligne, quand un tube relaie les octets sans coût                                                                                                                                                                                                                                                                                                  |

## Pour aller plus loin

- [Livre blanc de la couche IA](../ia/livre-blanc-couche-ia.md) — §2.2 invariants, §3 gouvernance, §6.6 auto-développement.
- [ADR-0004](0004-inference-llm-backend-supervise.md) — inférence orchestrée.
- `src/nodefony/src/service/dev/statusLine.ts`, `devChannel.ts`, `startupScreen.ts` — l'existant de #533.
