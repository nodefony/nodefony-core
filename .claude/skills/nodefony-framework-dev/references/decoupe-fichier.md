# Découper un gros fichier en modules — le protocole

> **Maintenance** : vérité courante, jamais un journal. Éditer en place ; l'historique vit dans
> `git log`. Une leçon payée pendant une découpe se fond en règle au § 8, pas en entrée datée.

Protocole UNIQUE pour sortir des familles d'un fichier trop gros (une classe où tout lit tout) sans
changer un comportement. Éprouvé sur les cinq premières extractions du noyau (#488, `Kernel.ts`) ;
sert les suivantes (#612) et le superviseur de développement (#957, `DevSupervisor.ts`). Une
découpe neuve suit CE texte : on ne réinvente pas la méthode, on adapte la table des mesures (§ 5).

## Sommaire

1. Les règles qui ne se négocient pas
2. Avant la première extraction : la carte
3. Le modèle de chaque étape
4. Le prompt de l'agent extracteur
5. Les preuves de l'agent principal
6. Les ancres
7. Revue, diff à l'auteur, commit
8. Pièges déjà payés

## 1. Les règles qui ne se négocient pas

- **Une extraction = une session = un commit**, annulable seul (`git revert`). **On a le droit de
  s'arrêter** : une famille trop risquée se laisse, motif écrit au ticket. Zéro régression passe
  avant la lisibilité.
- **Tests de caractérisation AVANT de déplacer** : ils figent le comportement ACTUEL de la famille
  et sont verts sur le code d'origine. Ce qui rougit après le déplacement, c'est le déplacement.
- **Celui qui écrit n'est pas celui qui juge.** Un agent extrait ; l'agent principal ne touche à
  rien pendant qu'il écrit, puis refait LUI-MÊME toutes les preuves (§ 5), sans reprendre un chiffre
  du rapport. Une revue adverse indépendante suit (§ 7).
- **Composition, jamais héritage** : la classe extraite est détenue par l'hôte ; une méthode
  publique perdue par l'hôte lui est déléguée (`return this.x.m(...)`) — aucun `bind`, closure ou
  getter qui alloue. Un contrat d'hôte étroit (`IPromptHost`, `IBuildHost`…) plutôt que l'hôte
  entier.
- **Un seul propriétaire par champ.** Un champ lu par plusieurs familles (ou sur le chemin de
  requête) reste DIRECT sur l'hôte : c'est la carte qui le dit, pas l'envie de vider le fichier.
- **Surface publique identique** : exports, membres publics et protégés, `.d.ts`. L'hôte
  ré-exporte ce qu'il perd tant qu'un consommateur l'importe par lui — aucun test ne change
  d'import pendant la découpe.
- **Rien de neuf en passant** : ni async, ni listener sans retrait démontré, ni allocation
  supplémentaire. Le code DÉPLACÉ reste verbatim, chemins Windows compris (on ne « corrige » pas en
  déplaçant : on corrige dans un commit à part).

## 2. Avant la première extraction : la carte

Une fois par fichier, dans un commentaire (ou le corps) du ticket — jamais dans un fichier du dépôt,
elle périt à la première extraction :

| Section               | Contenu                                                                                |
| --------------------- | -------------------------------------------------------------------------------------- |
| Familles              | ce qui part, vers quel fichier, quelle classe ou quelles fonctions pures               |
| Lu / écrit            | pour chaque champ partagé : qui l'écrit, qui le lit — c'est ce qui fixe les frontières |
| Ce qui reste          | l'orchestration, et POURQUOI chaque morceau ne se découpe pas                          |
| Risque et ordre       | nul → élevé ; les familles sans état d'abord, l'arbitrage de champs ensuite            |
| Tests de chaque étape | existants à garder verts, et « à écrire AVANT » quand il n'y en a pas                  |

La carte se fait vérifier affirmation par affirmation avant de servir (`@agent-nodefony-check-claims`,
`haiku`) : ses ancres et ses tailles dérivent dès l'extraction suivante — relire la ligne réelle au
moment de s'en servir.

## 3. Le modèle de chaque étape

| Geste                                                                              | Modèle, effort                                                        |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Déplacement quasi mécanique ; le seul choix délicat est écrit au prompt            | `sonnet`, `high`                                                      |
| Arbitrer la propriété de champs lus par plusieurs familles, ordre d'arrêt, signaux | `fable`, `max`                                                        |
| Jamais                                                                             | `haiku` — édition structurelle : il coupe par correspondance de texte |

Pourquoi c'est sûr : les preuves du § 5 et la revue du § 7 attrapent une extraction ratée quel que
soit le modèle ; l'erreur coûte une relance, pas une régression. Appel : `Agent`,
`subagent_type: "general-purpose"`, `description: "[<modèle>] #<ticket> étape <N> <famille>"`, en
arrière-plan, **sans worktree** (un worktree part de `main`, pas de `dev`).

## 4. Le prompt de l'agent extracteur

Prêt à coller ; remplacer les `<…>`, rien d'autre. Les mesures de l'étape 0 et de l'étape 4 se
prennent dans la table du § 5, selon le fichier découpé.

```text
MODÈLE : <sonnet, effort high — déplacement quasi mécanique, le seul choix délicat est écrit ci-dessous>
      OU <fable, effort max — arbitrer la propriété de champs lus par plusieurs familles exige un jugement
          d'architecture qu'un modèle moins fort rendrait plausible et faux>.

Dépôt <chemin>, branche <branche>, DIRECTEMENT dans l'arbre (pas de worktree). Ticket #<N> : lis
`gh issue view <N> --comments` — la CARTE de <fichier> y est ; ne la refais pas, relis la famille <FAMILLE>
(ce qui part, lu/écrit, ce qui reste, pièges).

🔴 INTERDITS : aucun geste sur l'index git (ni checkout, stash, restore, reset, add, commit, push,
branche) — lecture seule autorisée (diff, status, log, show). Ne supprime aucun fichier. Ne modifie ni
package.json, ni tsconfig*, ni configs rolldown. Pas de rm -rf. Aucun serveur laissé en vie.

Charge d'abord les skills `nodefony-framework-dev` (sa référence `references/decoupe-fichier.md` est CE
protocole), `nodefony-inspect`<, `nodefony-check-memory-health` si le fichier est sur le pipeline>. Lis le
MEMORY.md du dossier de <fichier>.

EXIGENCES DE L'AUTEUR : zéro régression, zéro bug ; seuls gains admis : lisibilité et performance.
Surface publique identique. Composition, méthodes publiques déléguées `return this.x.m(...)`. Un seul
propriétaire par champ ; <champs qui restent directs>. Code déplacé VERBATIM. Lazy-alloc ; aucun listener
sans retrait démontré ; rien d'async ajouté. Identifiants en anglais, TSDoc/commentaires en français,
TS strict (0 any, 0 ts-ignore, 0 `as unknown as`), imports `node:`. 1 règle = 1 implémentation.
<Choix délicat de l'étape, écrit en clair.>

ÉTAPE 0 — mesures AVANT toute édition, sorties ENTIÈRES dans tmp/runs/<N>-<étape>-*-before.log :
`npm run build` ; copie de `<workspace>/dist/types` → tmp/scratch/<N>-<étape>-types-before ;
`cd <workspace> && npx vitest run` ; <mesures propres au fichier, table § 5>.

ÉTAPE 1 — TESTS DE CARACTÉRISATION de <FAMILLE>, écrits et VERTS sur le code d'ORIGINE, avant tout déplacement.

ÉTAPE 2 — l'extraction : <FAMILLE> → `<nouveau fichier>` (<classe ou fonctions>). Relis les lignes RÉELLES.
Chaque test neuf vu ROUGE une fois : débrancher le déplacement, prouver le débranchement (`git diff --stat`
+ md5), restaurer par COPIE en quelques secondes — jamais une mutation laissée en place.

ÉTAPE 3 — ancres (§ 6 du protocole) : toute ancre `<fichier>#<Symbole>` dont le symbole est parti se
RÉORIENTE vers le nouveau fichier, dans docs/, <workspace>/docs/, MEMORY.md/CLAUDE.md, .claude/skills/*/references/
ET les commentaires du code. `.ai/ENV.md` se régénère (`npm run env:snapshot`). MEMORY.md du dossier mis à
jour en place (0 date, 0 avancement).

ÉTAPE 4 — preuves APRÈS (tmp/runs/<N>-<étape>-*-after.log) : `npm run clean && npm run build` ;
`npm run typecheck` (RACINE) ; `npx oxlint --deny-warnings <fichiers touchés>` ; tests du workspace (aucun
vert perdu, aucun saut en plus) ; <mesures propres au fichier> ; diff des `.d.ts` ; `npm run check:lang` ;
`node scripts/gates/check-type-assertions.mjs` ; `node scripts/gates/check-package-deps.mjs` ;
`node scripts/gates/check-import-specifiers.mjs` ; `npm run doc:anchors` ; `node scripts/repo/tmp-layout.mjs`.
Ne lance PAS test:all.

RAPPORT (≤ 80 lignes) : tableau avant/après ; fichiers touchés ; diff .d.ts ; tests neufs + preuve du rouge ;
ce qui n'a PAS été lancé ou est supposé ; doutes et risques (suspecte ton propre diff). Puis ARRÊTE-TOI.
```

## 5. Les preuves de l'agent principal

Refaites à la main, dans cet ordre, sur l'arbre que l'agent a laissé :

1. **Bloc retiré ≡ bloc déplacé** : `diff` du bloc enlevé à l'hôte contre le nouveau fichier. Écart
   admis : indentation, `this.#x` → paramètre ou contrat d'hôte. Tout autre écart se justifie.
2. `npm run clean && npm run build`, puis `npm run typecheck` à la racine.
3. **Types publiés** : `node .claude/skills/nodefony-release/scripts/compare-dts-exports.mjs tmp/scratch/<N>-<étape>-types-before <workspace>/dist/types <barrel>.d.ts <hôte>.d.ts` —
   exit 1 sur export perdu. Il ne voit PAS les membres privés : `diff` aussi des lignes du `.d.ts` de
   l'hôte (privés retirés attendus, rien d'autre).
4. Tests du workspace, comptes comparés à l'étape 0 ; gates du prompt (étape 4).
5. Les mesures propres au fichier :

| Fichier découpé                    | Mesures avant / après                                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hôte sur le pipeline (`Kernel.ts`) | serveur `start.sh` → `cd src/packages/@nodefony/http && npm run test:memory` et `npm run test:load`, puis `npx nodefony stop` AVANT toute édition ; boot console ×7 + tas (`node .claude/skills/nodefony-load-test/scripts/console-boot-bench.mjs 7 tmp/bench/<N>-<étape>-console-boot-<avant\|après>.json`) — écart > 5 % bloquant |
| Superviseur (`DevSupervisor.ts`)   | `devSupervisorHeld.test.ts`, `detachedStart.test.ts` et la mort du groupe entier ; après les étapes qui touchent terminal, signaux, verrou ou build : ces suites sur les TROIS systèmes de la CI                                                                                                                                    |

## 6. Les ancres

Le dépôt n'écrit plus d'ancre de ligne (`fichier:N` est refusé et converti par
`npm run doc:anchors:fix`) : une ancre est `<fichier>.ts#<Symbole>`. Elle survit à tout ce qui se
passe DANS le fichier ; elle casse quand le symbole en SORT. D'où :

- **Lister ce qui casse** : `rg -n --hidden '<hôte>\.ts#(<Sym1>|<Sym2>…)' -g '!**/node_modules/**' -g '!.git/**' -g '!tmp/**'`
  sur les symboles déplacés — `--hidden` obligatoire, sinon `.claude/` est ignoré.
- **Réorienter** chaque occurrence vers `<nouveau fichier>.ts#<Symbole>` (ou
  `#<Classe>.<méthode>` si une méthode privée est devenue une méthode publique de la classe extraite).
- **Contrôler** : `npm run doc:anchors` (corpus docs) ; la CI lance aussi `anchor-check.mjs` sur
  `.claude/skills/*/references/*.md`, à lancer en local de la même façon. Les ancres dans les
  **commentaires du code** et les `MEMORY.md`/`CLAUDE.md` hors corpus ne sont vues par aucun
  contrôle : le `rg` ci-dessus est la seule preuve, à relancer après la réorientation (0 attendu).
- **Les tickets ouverts** : `node .claude/skills/nodefony-ticket/scripts/ticket-verify.mjs --touched-by <commit>`
  nomme ceux qui citent les fichiers touchés ; corriger leurs ancres par symbole.

## 7. Revue, diff à l'auteur, commit

1. **Revue adverse** : agent indépendant en lecture seule, qui reçoit le DIFF et la carte, jamais ma
   conclusion — il cherche un comportement déplacé (ordre d'arrêt, remise à zéro d'un compteur,
   listener, `process.exit`).
2. **L'auteur voit le diff AVANT le commit** sur toute étape de risque moyen ou élevé.
3. Commit (message avec les mesures avant/après), push, CI verte sur les trois systèmes — à
   CHAQUE étape : elle ne coûte rien et reste la seule preuve sous Windows.
4. **`NF_RUN_CLI_BOOT=1 npm run test:all` UNE fois, après la dernière étape**
   (`-- --dialects` si l'hôte touche l'ORM), pas à chaque extraction : une passe complète coûte
   plus que la découpe d'une étape, et la suite du workspace, lancée à chaque étape, couvre déjà
   l'hôte. Rouge → `git bisect` sur les commits de la découpe (un par étape, chacun vert sur sa
   suite : ~9 étapes = 3 ou 4 passes). Une étape qui touche le terminal, les signaux, le verrou
   d'instance ou le build garde, elle, son test ciblé du démarrage réel avant son push :
   `cd src/nodefony && NF_RUN_CLI_BOOT=1 npx vitest run src/tests/CliIntegration.test.ts`.

## 8. Pièges déjà payés

- **Pendant que l'agent édite, l'agent principal ne commite RIEN** : l'index est partagé, un commit
  d'un autre sujet a emporté un fichier de mutation de l'agent. Arbre propre et poussé AVANT de lancer.
- **La garde git refuse `reset`/`restore` sur arbre sale** : on ne répare pas l'historique pendant
  qu'un agent travaille.
- **`skills:check` lit l'ARBRE de travail** : il refuse un commit pendant que l'agent modifie des
  skills ; régénérer (`npm run skills:doc`) et n'indexer que ses propres lignes.
- **L'agent ne réoriente pas les ancres de `.claude/skills/*/references/`** ni celles des
  `MEMORY.md`/`CLAUDE.md` hors de son dossier, sauf si le prompt les nomme — il les nomme (§ 4).
- **Une constante partagée entre le superviseur et le noyau** va dans
  `src/nodefony/src/service/dev/devChannelBase.ts`, jamais dans un fichier du noyau.
- **`oxlint`** : l'idiome d'égalité stricte de types (`<T>() => T extends A ? 1 : 2`) déclenche
  `no-unnecessary-type-parameters` → dérogation AVEC raison (précédent : `injector.ts`).
- **Un import de type vers l'hôte** (`import type` de `./Kernel` depuis le fichier extrait) est un
  cycle de types seul : admis le temps de la découpe, levé par une étape TYPES.
- **Un boot mesuré sur une machine chargée ne compare rien** : A/B alterné sur le même `dist`.
