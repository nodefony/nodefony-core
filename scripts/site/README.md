<!-- GÉNÉRÉ par .claude/skills/nodefony-skill/scripts/skills-doc.mjs (`npm run skills:doc`) — seul le bloc « À savoir » s'écrit à la main, il est conservé. -->

# `scripts/site/`

Rendu du site de documentation publié et de ses pages annexes.

## À savoir avant d'y toucher

<!-- À LA MAIN : début -->

_Rien de noté : ce qui se découvre en travaillant ici s'écrit dans ce bloc._

<!-- À LA MAIN : fin -->

Index de tout l'outillage : [`scripts/`](../README.md).

- [`lib/`](lib/README.md) — Helpers propres au rendu du site de documentation.

## [`adr-publication.test.mjs`](adr-publication.test.mjs)

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `site/lib/adr-publication.mjs`

## [`api-reference.test.mjs`](api-reference.test.mjs)

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `site/lib/api-reference.mjs`

## [`assemble-site.mjs`](assemble-site.mjs)

Assemble le site en ligne à partir de rendus DÉJÀ faits : la version publiée à la racine, `dev` sous `/next/`, chaque release archivée sous `/<version>/`.

- **Usage** : `node scripts/site/assemble-site.mjs --published <dossier> --out <dossier> [--next <dossier>] [--archives <dossier>] [--version <x.y.z>]`
- **Appelé par** : `pages.yml` · `site/check-site-lighthouse.mjs`
- **Testé par** : `site/site-versions.test.mjs`
- **Utilise** : `lib/repo-root.mjs` · `site/lib/out-dir.mjs` · `site/lib/site-versions.mjs`

## [`build-docs-site.mjs`](build-docs-site.mjs)

Construit le SITE de documentation publié — toute la doc Nodefony en HTML autonome, régénérée à chaque release.

- **Usage** : `node scripts/site/build-docs-site.mjs [--out tmp/sites/docs] [--mount /docs] [--channel published|next] [--quiet]`
- **Usage** : `node scripts/site/build-docs-site.mjs --list`
- **Appelé par** : `node.js.yml` · `.githooks/pre-push` · `site/build-site.mjs` · `.claude/skills/nodefony-devkit-bench/scripts/bench-first-impression.mjs` · `.claude/skills/nodefony-documentation/scripts/doc-lint.mjs` · `.claude/skills/nodefony-documentation/scripts/render-figures.mjs`
- **Utilise** : `lib/doc-links.mjs` · `lib/repo-root.mjs` · `site/lib/admonitions.mjs` · `site/lib/adr-publication.mjs` · `site/lib/api-reference.mjs` · `site/lib/doc-images.mjs` · `site/lib/french-spacing.mjs` · `site/lib/html-text.mjs` · `site/lib/markdown-source.mjs` · `site/lib/module-docs.mjs` · `site/lib/out-dir.mjs` · `site/lib/page-chrome.mjs` · `site/lib/page-summary.mjs` · `site/lib/seo-head.mjs` · `site/lib/site-nav.mjs` · `site/lib/site-versions.mjs` · `site/lib/translations.mjs` · `site/lib/webmcp-tools.mjs` · `site/markdown-highlight.mjs`

## [`build-perf-site.mjs`](build-perf-site.mjs)

Construit le site « Performance » publié — une page par version, plus `latest`.

- **Usage** : `node scripts/site/build-perf-site.mjs [--out tmp/sites/perf] [--data docs/performance/data]`
- **Appelé par** : `site/build-site.mjs`
- **Utilise** : `lib/repo-root.mjs` · `site/lib/html-text.mjs` · `site/lib/page-summary.mjs` · `site/lib/seo-head.mjs` · `site/lib/site-nav.mjs` · `site/markdown-highlight.mjs`

## [`build-qualite-site.mjs`](build-qualite-site.mjs)

Construit le site « Qualité » publié — le verdict d'une CAMPAGNE DE TEST par version.

- **Usage** : `node scripts/site/build-qualite-site.mjs [--out tmp/sites/quality] [--data docs/qualite/data]`
- **Appelé par** : `site/build-site.mjs`
- **Utilise** : `lib/repo-root.mjs` · `site/lib/page-summary.mjs` · `site/lib/seo-head.mjs` · `site/lib/site-nav.mjs`

## [`build-site-plan.mjs`](build-site-plan.mjs)

Publie le PLAN du site : `llms.txt`, `sitemap.xml` et `robots.txt`.

- **Usage** : `npm run site:plan`
- **Usage** : `node scripts/site/build-site-plan.mjs [--out tmp/sites/docs] [--base <url>]`
- **Appelé par** : `npm run site:plan` · `site/build-site.mjs`
- **Utilise** : `lib/repo-root.mjs` · `site/lib/app-template-deps.mjs` · `site/lib/llms-plan.mjs` · `site/lib/search-agreement.mjs` · `site/lib/seo-check.mjs` · `site/lib/sitemap.mjs`

## [`build-site.mjs`](build-site.mjs)

Rend UN site complet — accueil, documentation, mesures, qualité, plan — dans un dossier, pour une version donnée.

- **Usage** : `node scripts/site/build-site.mjs --out dist-site [--channel published|next] [--site-url <url>]`
- **Appelé par** : `node.js.yml` · `pages.yml` · `release.yml`
- **Testé par** : `site/site-versions.test.mjs`
- **Utilise** : `lib/repo-root.mjs` · `generate/generate-symbols.ts` · `site/build-docs-site.mjs` · `site/build-perf-site.mjs` · `site/build-qualite-site.mjs` · `site/build-site-plan.mjs` · `site/check-site-seo.mjs` · `site/lib/out-dir.mjs` · `site/lib/site-versions.mjs` · `site/readme-html.mjs` · `repo/turbo.mjs`

## [`check-site-lighthouse.mjs`](check-site-lighthouse.mjs)

Contrôle la vitesse, l'accessibilité, les bonnes pratiques et le référencement du site bâti, avec Lighthouse, en téléphone simulé.

- **Usage** : `node scripts/site/check-site-lighthouse.mjs <site assemblé> [--runs 3] [--out <dossier>] [/page/ …]`
- **Variable** `GITHUB_ACTIONS`
- **Variable** `GITHUB_STEP_SUMMARY`
- **Appelé par** : `pages.yml`
- **Utilise** : `site/assemble-site.mjs` · `site/lib/lighthouse-verdict.mjs`

## [`check-site-links.mjs`](check-site-links.mjs)

Refuse un site dont un lien interne ne mène nulle part.

- **Usage** : `node scripts/site/check-site-links.mjs <dossier-du-site>`
- **Appelé par** : `pages.yml`
- **Testé par** : `site/site-versions.test.mjs` · `.claude/skills/nodefony-identifiers/scripts/check-identifier-language.test.mjs`
- **Utilise** : `site/lib/site-versions.mjs`

## [`check-site-seo.mjs`](check-site-seo.mjs)

Refuse un site RENDU dont une page n'a pas son référencement propre : titre, description, adresse canonique, aperçu de partage, données structurées — et aucun titre ni description partagé par deux pages.

- **Usage** : `node scripts/site/check-site-seo.mjs <dossier-rendu> [--site-url <url>] [--noindex] [--json]`
- **Appelé par** : `site/build-site.mjs`
- **Utilise** : `site/lib/seo-check.mjs`

## [`doc-images.test.mjs`](doc-images.test.mjs)

La hauteur occupe les trois octets 27 à 29.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `site/lib/doc-images.mjs`

## [`french-spacing.test.mjs`](french-spacing.test.mjs)

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `site/lib/french-spacing.mjs`

## [`html-text.test.mjs`](html-text.test.mjs)

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `site/lib/html-text.mjs`

## [`lighthouse-verdict.test.mjs`](lighthouse-verdict.test.mjs)

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `site/lib/lighthouse-verdict.mjs`

## [`llms-plan.test.mjs`](llms-plan.test.mjs)

Éprouve le plan `llms.txt` du site et le résumé de page qu'il cite.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `generate/env-snapshot.ts` · `site/lib/llms-plan.mjs` · `site/lib/page-summary.mjs`

## [`markdown-highlight.mjs`](markdown-highlight.mjs)

markdown-highlight.mjs — coloration syntaxique des blocs de code du site publié.

- **Usage** : `import { highlight, STYLE_CODE } from "./markdown-highlight.mjs"`
- **Appelé par** : `generate/white-paper.mjs` · `site/build-docs-site.mjs` · `site/build-perf-site.mjs` · `site/readme-html.mjs`

## [`markdown-source.test.mjs`](markdown-source.test.mjs)

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `site/lib/markdown-source.mjs`

## [`page-chrome.test.mjs`](page-chrome.test.mjs)

Le bouton de langue ne se montre que sur une page RÉELLEMENT traduite, et l'habillage d'une page parle sa langue.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `site/lib/admonitions.mjs` · `site/lib/page-chrome.mjs` · `site/lib/translations.mjs`

## [`perf-figures.test.mjs`](perf-figures.test.mjs)

Le registre des figures du dossier de performance : chaque nombre dessiné doit se retrouver dans le jeu publié, et une figure appelée sans données doit faire échouer la page au lieu d'y laisser un trou.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `lib/repo-root.mjs`

## [`print-theme.test.mjs`](print-theme.test.mjs)

Un lecteur en thème sombre imprime une page CLAIRE, figures comprises.

- **Lancé par** : `npm run test:tooling`

## [`readme-html.mjs`](readme-html.mjs)

readme-html.mjs — Nodefony, matrice de présentation (10 minutes).

- **Usage** : `node scripts/site/readme-html.mjs [fichier-de-sortie.html] [--channel published|next]`
- **Appelé par** : `site/build-site.mjs` · `.claude/skills/nodefony-devkit-bench/scripts/bench-first-impression.mjs`
- **Utilise** : `lib/repo-root.mjs` · `site/lib/admonitions.mjs` · `site/lib/html-text.mjs` · `site/lib/seo-head.mjs` · `site/lib/site-versions.mjs` · `site/markdown-highlight.mjs` · `release/release-core.mjs`

## [`render-og-image.mjs`](render-og-image.mjs)

Rend l'IMAGE D'APERÇU du site — celle qu'affiche un lien partagé (Open Graph, cartes) : 1200 × 630, PNG (les aperçus refusent le SVG).

- **Usage** : `node scripts/site/render-og-image.mjs [--out docs/assets/og-image.png]`
- **Appelé par** : aucun automate
- **Utilise** : `lib/repo-root.mjs`

## [`schemas-organigramme.test.mjs`](schemas-organigramme.test.mjs)

Le tracé des organigrammes du site — jugé sur le CORPUS réel.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `lib/repo-root.mjs`

## [`schemas-sequence.test.mjs`](schemas-sequence.test.mjs)

Les diagrammes de séquence du site tiennent leurs libellés — sur le CORPUS réel.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `lib/repo-root.mjs`

## [`search-agreement.test.mjs`](search-agreement.test.mjs)

Le plan et l'index de recherche, confrontés page à page, langues comprises.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `site/lib/search-agreement.mjs`

## [`seo-check.test.mjs`](seo-check.test.mjs)

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `site/lib/seo-check.mjs`

## [`site-nav.test.mjs`](site-nav.test.mjs)

Le menu des sites voisins (performance, qualité) : des liens RELATIFS justes depuis chaque profondeur, et la bonne entrée allumée.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `site/lib/site-nav.mjs`

## [`site-plan.test.mjs`](site-plan.test.mjs)

Éprouve le lecteur de dépendances du gabarit d'application.

- **Lancé par** : `npm run test:site-plan` · `node.js.yml` · `npm run test:tooling`
- **Utilise** : `lib/repo-root.mjs` · `site/lib/app-template-deps.mjs` · `site/lib/sitemap.mjs`

## [`site-versions.test.mjs`](site-versions.test.mjs)

Éprouve l'agencement des versions du site et le dossier de sortie neuf.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `lib/repo-root.mjs` · `site/assemble-site.mjs` · `site/build-site.mjs` · `site/check-site-links.mjs` · `site/lib/out-dir.mjs` · `site/lib/site-versions.mjs`

## [`translations.test.mjs`](translations.test.mjs)

L'adresse d'une traduction suit la convention : `/<langue>` + celle de la source.

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `site/lib/markdown-source.mjs` · `site/lib/seo-check.mjs` · `site/lib/seo-head.mjs` · `site/lib/translations.mjs`

## [`webmcp-tools.test.mjs`](webmcp-tools.test.mjs)

Les outils WebMCP du site, exécutés TELS QU'ILS SONT SERVIS : la chaîne `WEBMCP_TOOLS_JS` tourne dans un faux document (node:vm), avec le moteur de recherche sérialisé comme le fait le générateur (`searchDocs.toString()`). Aucun navigateur n'implémente encore WebMCP hors d'un essai de Chrome : c'est ce banc qui dit que les deux outils répondent juste. /

- **Lancé par** : `npm run test:tooling`
- **Utilise** : `site/lib/webmcp-tools.mjs`
