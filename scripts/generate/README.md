<!-- GÉNÉRÉ par .claude/skills/nodefony-skill/scripts/skills-doc.mjs (`npm run skills:doc`) — seul le bloc « À savoir » s'écrit à la main, il est conservé. -->

# `scripts/generate/`

Génération d'artefacts : graphe symbolique, page de manuel, catalogue d'environnement, logo.

## À savoir avant d'y toucher

<!-- À LA MAIN : début -->

_Rien de noté : ce qui se découvre en travaillant ici s'écrit dans ce bloc._

<!-- À LA MAIN : fin -->

Index de tout l'outillage : [`scripts/`](../README.md).

## [`brand-assets.mjs`](brand-assets.mjs)

brand-assets.mjs — dérive le PNG et le favicon du logo depuis sa source SVG.

- **Usage** : `node scripts/generate/brand-assets.mjs`
- **Appelé par** : aucun automate
- **Utilise** : `lib/repo-root.mjs`

## [`demo-video.mjs`](demo-video.mjs)

Fabrique la vidéo d'essai de la démo « Vidéo par plages » (#747) : `src/nodefony/assets/demo-video.mp4`, que `create app --demo` copie dans `media/` du module de démo (`renderDemoLayer`, moteur du scaffold).

- **Usage** : `node scripts/generate/demo-video.mjs`
- **Appelé par** : aucun automate

## [`env-catalog.ts`](env-catalog.ts)

Ce que les variables de DÉCOR DE BANC font — la seule part qu'aucun automate ne sait rendre.

- **Usage** : `import { BENCH_DECOR, type IEnvDeclaration } from "./env-catalog"`
- **Appelé par** : `generate/env-snapshot.ts`
- **Utilise** : `release/compat.mjs`

## [`env-reference.test.ts`](env-reference.test.ts)

Éprouve les cellules du tableau des variables d'environnement : une valeur ne doit jamais couper sa cellule, ni s'afficher avec un échappement de trop.

- **Usage** : `npm run test:tooling`
- **Lancé par** : `npm run test:tooling`
- **Utilise** : `generate/env-reference.ts`

## [`env-reference.ts`](env-reference.ts)

La page PUBLIQUE des variables d'environnement, rendue depuis les registres du produit — jamais écrite à la main.

- **Usage** : `import { renderEnvReference } from "./env-reference"`
- **Produit** : docs/guides/variables-environnement.md (écrit par son appelant)
- **Appelé par** : `generate/env-snapshot.ts`
- **Testé par** : `generate/env-reference.test.ts`
- **Utilise** : `lib/repo-root.mjs`

## [`env-snapshot.ts`](env-snapshot.ts)

Catalogue des variables d'environnement — projection DÉRIVÉE, jamais saisie.

- **Usage** : `npm run env:snapshot`
- **Usage** : `tsx scripts/generate/env-snapshot.ts --check`
- **Variable** `NF_X`
- **Appelé par** : `npm run env:snapshot` · `.githooks/pre-commit`
- **Testé par** : `site/llms-plan.test.mjs`
- **Utilise** : `lib/repo-root.mjs` · `test/vitest/gates.ts` · `generate/env-catalog.ts` · `generate/env-reference.ts`

## [`generate-man.mjs`](generate-man.mjs)

Écrit `src/nodefony/man/nodefony.1` depuis le CLI RÉEL.

- **Usage** : `node scripts/generate/generate-man.mjs`
- **Usage** : `node scripts/generate/generate-man.mjs --check`
- **Appelé par** : `release/release.mjs`
- **Testé par** : `src/nodefony/src/tests/manPage.test.ts`
- **Utilise** : `lib/repo-root.mjs`

## [`generate-password-blocklist.mjs`](generate-password-blocklist.mjs)

Fige la liste des mots de passe les plus courants en artefact VERSIONNÉ.

- **Usage** : `node scripts/generate/generate-password-blocklist.mjs <fichier-source> [...autres]`
- **Appelé par** : aucun automate
- **Testé par** : `src/packages/@nodefony/user/tests/unit/passwordPolicy.test.ts`

## [`generate-symbols.config.ts`](generate-symbols.config.ts)

Configuration for scripts/generate/generate-symbols.ts

- **Usage** : `import config from "./generate-symbols.config.ts"`
- **Appelé par** : `generate/generate-symbols.ts`

## [`generate-symbols.ts`](generate-symbols.ts)

generate-symbols.ts — Symbol graph extractor for AI agents.

- **Usage** : `npm run generate-symbols`
- **Option** `--verbose` — détail ligne par ligne des homonymes
- **Option** `--check-staged` — code 1 si un fichier indexé touche la zone parsée
- **Option** `--check-range` — <de> <à>  code 1 si la zone a bougé entre deux révisions, ou si le graphe manque
- **Appelé par** : `npm run generate-symbols` · `node.js.yml` · `site/build-site.mjs`
- **Utilise** : `lib/repo-root.mjs` · `lib/symbols-publish.mjs` · `generate/generate-symbols.config.ts`

## [`observability-dashboards.mjs`](observability-dashboards.mjs)

Tableaux de bord d'EXEMPLE des journaux Nodefony — Grafana (Loki) et OpenSearch Dashboards — rendus depuis UNE liste de panneaux.

- **Usage** : `node scripts/generate/observability-dashboards.mjs          # réécrit les deux exemples`
- **Usage** : `node scripts/generate/observability-dashboards.mjs --check  # sortie 1 si un exemple est périmé`
- **Produit** : src/nodefony/templates/app/complete/docker/examples/dashboards/{grafana,opensearch}-nodefony-logs.*.tpl
- **Appelé par** : aucun automate
- **Testé par** : `generate/observability-dashboards.test.mjs`

## [`observability-dashboards.test.mjs`](observability-dashboards.test.mjs)

Les tableaux de bord d'exemple livrés aux applications sont GÉNÉRÉS : un fichier retouché à la main, ou un générateur modifié sans régénérer, fait diverger ce que le dépôt montre de ce qu'il livre. /

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `generate/observability-dashboards.mjs`

## [`readmes.mjs`](readmes.mjs)

readmes.mjs — assemble les trois README depuis UNE matrice de sections.

- **Usage** : `node scripts/generate/readmes.mjs [--check]`
- **Appelé par** : `npm run readme:build` · `node.js.yml`
- **Testé par** : `generate/readmes.test.mjs`
- **Utilise** : `lib/repo-root.mjs` · `lib/workspaces.mjs` · `site/lib/module-docs.mjs`

## [`readmes.test.mjs`](readmes.test.mjs)

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `lib/repo-root.mjs` · `generate/readmes.mjs` · `site/lib/module-docs.mjs`

## [`white-paper.mjs`](white-paper.mjs)

Rend le livre blanc de la couche IA en HTML autonome, depuis sa source Markdown.

- **Usage** : `node scripts/generate/white-paper.mjs [source.md] [sortie.html]`
- **Appelé par** : aucun automate
- **Utilise** : `site/lib/french-spacing.mjs` · `site/lib/html-text.mjs` · `site/markdown-highlight.mjs`
