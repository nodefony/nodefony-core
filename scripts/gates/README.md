<!-- GÉNÉRÉ par .claude/skills/nodefony-skill/scripts/skills-doc.mjs (`npm run skills:doc`) — seul le bloc « À savoir » s'écrit à la main, il est conservé. -->

# `scripts/gates/`

Gardes de commit et de forge : chacune refuse un état précis du dépôt.

## À savoir avant d'y toucher

<!-- À LA MAIN : début -->

_Rien de noté : ce qui se découvre en travaillant ici s'écrit dans ce bloc._

<!-- À LA MAIN : fin -->

Index de tout l'outillage : [`scripts/`](../README.md).

## [`check-adr-deferrals.mjs`](check-adr-deferrals.mjs)

check-adr-deferrals — une promesse d'ADR a un ticket qui la porte.

- **Usage** : `node scripts/gates/check-adr-deferrals.mjs`
- **Usage** : `node scripts/gates/check-adr-deferrals.mjs --offline`
- **Option** `--offline` — ne joint pas GitHub : seul le contrôle 1 tourne, sortie 2 s'il passe
- **Appelé par** : `npm run check:adr`
- **Testé par** : `gates/check-adr-deferrals.test.mjs`

## [`check-adr-deferrals.test.mjs`](check-adr-deferrals.test.mjs)

Suite du gate des promesses d'ADR — écrite pour le faire ÉCHOUER.

- **Lancé par** : `npm run test:pilotage` · `npm run test:tooling`
- **Utilise** : `gates/check-adr-deferrals.mjs`

## [`check-bundle-syntax.mjs`](check-bundle-syntax.mjs)

Gate : chaque fichier JavaScript d'un bundle de front BÂTI doit être lisible par V8.

- **Usage** : `npm run check:bundles`
- **Usage** : `npm run check:bundles -- <dossier> [<dossier>…] [--allow-empty]`
- **Appelé par** : `npm run check:bundles`
- **Testé par** : `gates/check-bundle-syntax.test.mjs`

## [`check-bundle-syntax.test.mjs`](check-bundle-syntax.test.mjs)

Éprouve le gate de syntaxe des bundles : il doit REFUSER un fichier que V8 ne lit pas, accepter l'ESM valide, trouver les dossiers de build sous les deux séparateurs, et ne jamais rendre vert sur zéro fichier. /

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `gates/check-bundle-syntax.mjs`

## [`check-externals.mjs`](check-externals.mjs)

Audit de la dérive `external` ⇄ manifeste, sur TOUT le dépôt — core, packages ET modules.

- **Usage** : `npm run externals:check`
- **Usage** : `node scripts/gates/check-externals.mjs --json`
- **Appelé par** : `npm run externals:check`
- **Testé par** : `gates/check-externals.test.mjs`

## [`check-externals.test.mjs`](check-externals.test.mjs)

Suite de l'audit `external` — écrite pour le faire ÉCHOUER, pas pour l'accompagner.

- **Lancé par** : `npm run test:externals` · `npm run test:tooling`
- **Utilise** : `gates/check-externals.mjs`

## [`check-generated-protobuf.mjs`](check-generated-protobuf.mjs)

Gate — le code protobuf VERSIONNÉ est-il celui que ses contrats produisent ?

- **Usage** : `node scripts/gates/check-generated-protobuf.mjs [--write]`
- **Appelé par** : `node.js.yml` · `.githooks/_read-only-gates.sh`
- **Testé par** : `gates/check-generated-protobuf.test.mjs`

## [`check-generated-protobuf.test.mjs`](check-generated-protobuf.test.mjs)

`syncTree` — la régénération EN PLACE (`--write`) du gate protobuf.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `gates/check-generated-protobuf.mjs`

## [`check-import-specifiers.mjs`](check-import-specifiers.mjs)

check-import-specifiers — un `import()` ne reçoit jamais un chemin NATIF.

- **Usage** : `node scripts/gates/check-import-specifiers.mjs          # fichiers SUIVIS de src/, scripts/, .claude/skills/`
- **Usage** : `node scripts/gates/check-import-specifiers.mjs <fichier…>`
- **Produit** : chaque `import()` fautif, `fichier:ligne:colonne`, avec l'origine du chemin ; sortie 1 si un seul l'est
- **Appelé par** : `node.js.yml`
- **Testé par** : `gates/check-import-specifiers.test.mjs`

## [`check-import-specifiers.test.mjs`](check-import-specifiers.test.mjs)

Suite du gate `import()` de chemin natif — écrite pour le faire ÉCHOUER.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `gates/check-import-specifiers.mjs`

## [`check-licenses.mjs`](check-licenses.mjs)

check-licenses — DÉLÈGUE à la commande du produit, et ne décide plus rien.

- **Usage** : `node scripts/gates/check-licenses.mjs [--json] [--cwd <dir>]`
- **Produit** : celle de `nodefony licenses`, verbatim, avec son code de sortie
- **Appelé par** : `npm run check:licenses`
- **Utilise** : `lib/repo-root.mjs`

## [`check-no-nul-bytes.mjs`](check-no-nul-bytes.mjs)

check-no-nul-bytes — un octet NUL dans une source la rend INVISIBLE aux outils.

- **Usage** : `node scripts/gates/check-no-nul-bytes.mjs           # tous les fichiers SUIVIS`
- **Usage** : `node scripts/gates/check-no-nul-bytes.mjs --staged  # ceux de l'index (pre-commit)`
- **Produit** : la liste des fichiers fautifs avec la ligne du premier octet ; sortie 1 si un seul l'est
- **Appelé par** : `npm run check:nul` · `.githooks/pre-commit`

## [`check-package-deps.mjs`](check-package-deps.mjs)

Garde de pré-commit — surface des paquets du dépôt du framework.

- **Usage** : `node scripts/gates/check-package-deps.mjs`
- **Appelé par** : `.githooks/_read-only-gates.sh`
- **Utilise** : `lib/repo-root.mjs`

## [`check-platform-channels.mjs`](check-platform-channels.mjs)

Gate — aucun nom de canal/méthode de plateforme écrit EN DUR dans le code.

- **Usage** : `node scripts/gates/check-platform-channels.mjs`
- **Appelé par** : `.githooks/_read-only-gates.sh`

## [`check-portable-filenames.mjs`](check-portable-filenames.mjs)

check-portable-filenames — un nom de fichier que Windows REFUSE ne doit pas entrer.

- **Usage** : `node scripts/gates/check-portable-filenames.mjs           # tous les fichiers SUIVIS`
- **Usage** : `node scripts/gates/check-portable-filenames.mjs --staged  # ceux de l'index (pre-commit)`
- **Produit** : la liste des noms refusés, avec la raison exacte ; sortie 1 si un seul l'est
- **Appelé par** : `npm run check:filenames` · `.githooks/pre-commit`

## [`check-script-descriptions.mjs`](check-script-descriptions.mjs)

check-script-descriptions — chaque script `npm` dit ce qu'il fait.

- **Usage** : `node scripts/gates/check-script-descriptions.mjs`
- **Usage** : `node scripts/gates/check-script-descriptions.mjs <autre/package.json> [...]`
- **Produit** : la liste des manquants et des orphelines ; sortie 1 si l'une existe
- **Appelé par** : `npm run check:scripts`

## [`check-shell-syntax.mjs`](check-shell-syntax.mjs)

check-shell-syntax — un script shell qui ne se PARSE pas meurt à l'exécution, au milieu de son travail, jamais au moment où on l'écrit.

- **Usage** : `node scripts/gates/check-shell-syntax.mjs           # tous les .sh SUIVIS`
- **Usage** : `node scripts/gates/check-shell-syntax.mjs --staged  # ceux de l'index (pre-commit)`
- **Produit** : chaque script fautif avec l'erreur de bash ; sortie 1 si un seul l'est
- **Appelé par** : `.githooks/pre-commit`
- **Testé par** : `gates/check-shell-syntax.test.mjs`

## [`check-shell-syntax.test.mjs`](check-shell-syntax.test.mjs)

Suite du contrôle de syntaxe shell — écrite pour le faire ÉCHOUER.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `gates/check-shell-syntax.mjs`

## [`check-symbol-stability.mjs`](check-symbol-stability.mjs)

Gate — les symboles expérimentaux d'un paquet STABLE sont exactement ceux que la politique de compatibilité nomme (ADR-0026 D11, critère 43 de #695).

- **Usage** : `node scripts/gates/check-symbol-stability.mjs [--list]`
- **Appelé par** : `node.js.yml`
- **Testé par** : `gates/check-symbol-stability.test.mjs`
- **Utilise** : `lib/workspaces.mjs` · `release/api-diff-core.mjs`

## [`check-symbol-stability.test.mjs`](check-symbol-stability.test.mjs)

Le gate des symboles expérimentaux d'un paquet stable (ADR-0026 D11), éprouvé sur ses fonctions pures : lecture du tableau, comparaison dans les deux sens, page qui documente un symbole. /

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `gates/check-symbol-stability.mjs`

## [`check-type-assertions.mjs`](check-type-assertions.mjs)

check-type-assertions — cliquet : le total des conversions de type qui RESSERRENT un type (`x as T` plus étroit que `x`, donc `as unknown as T`) ne monte jamais, paquet par paquet.

- **Usage** : `node scripts/gates/check-type-assertions.mjs            # contrôle`
- **Usage** : `node scripts/gates/check-type-assertions.mjs --update   # abaisse les plafonds (jamais ne les monte)`
- **Usage** : `node scripts/gates/check-type-assertions.mjs --triage   # relevé : d'où vient chaque valeur convertie (#572)`
- **Option** `--timeout-ms` — délai laissé à oxlint, en millisecondes (défaut 120000)
- **Produit** : l'écart par paquet ; sortie 0 tenu · 1 refusé · 78 oxlint n'a pas répondu (ou figé au-delà du délai)
- **Appelé par** : `node.js.yml` · `.githooks/_read-only-gates.sh`
- **Testé par** : `gates/check-type-assertions.test.mjs`

## [`check-type-assertions.test.mjs`](check-type-assertions.test.mjs)

Suite du cliquet des conversions de type — le délai laissé à oxlint.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `gates/check-type-assertions.mjs`

## [`dev-credentials.test.mjs`](dev-credentials.test.mjs)

Gate — UN SEUL mot de passe de développement, et tout ce qui l'annonce dit vrai.

- **Lancé par** : `npm run test:dev-credentials` · `npm run test:tooling`
- **Utilise** : `lib/repo-root.mjs`

## [`size-check.mjs`](size-check.mjs)

Gate de budget bundle des subpaths client (ADR-0007 D10).

- **Usage** : `npm run size:check`
- **Usage** : `npm run size:check -- --json`
- **Appelé par** : `npm run size:check` · `release/release.mjs`
- **Testé par** : `gates/size-check.test.mjs`
- **Utilise** : `lib/repo-root.mjs`

## [`size-check.test.mjs`](size-check.test.mjs)

Le budget d'une entrée porte sur ce que la page télécharge en l'important : elle et ses imports statiques. Le code à la demande se lit à côté.

- **Usage** : `npm run test:tooling`
- **Lancé par** : `npm run test:tooling`
- **Utilise** : `gates/size-check.mjs`

## [`vitest-tmp-guard.test.mjs`](vitest-tmp-guard.test.mjs)

Toute configuration vitest du dépôt pose la garde des dossiers temporaires (scripts/test/vitest/tmp-guard.ts). Une config qui l'oublie rouvre la fuite qu'elle ferme : 28 454 entrées et 42 Go laissés dans le dossier temporaire du système avant elle — et un oubli ne se verrait pas, puisqu'une passe sans garde est verte.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `lib/repo-root.mjs` · `test/vitest/tmp-guard.ts`
