<!-- GÉNÉRÉ par .claude/skills/nodefony-skill/scripts/skills-doc.mjs (`npm run skills:doc`) — seul le bloc « À savoir » s'écrit à la main, il est conservé. -->

# `scripts/ci/`

Ce que la forge lance ou éprouve sur elle-même.

## À savoir avant d'y toucher

<!-- À LA MAIN : début -->

_Rien de noté : ce qui se découvre en travaillant ici s'écrit dans ce bloc._

<!-- À LA MAIN : fin -->

Index de tout l'outillage : [`scripts/`](../README.md).

## [`action-pins.mjs`](action-pins.mjs)

Épingles des actions GitHub — une seule implémentation pour le gate (`actions-pinned.test.mjs`) et pour l'humain qui doit les tenir à jour.

- **Usage** : `node scripts/ci/action-pins.mjs [--write | --resolve owner/repo@vX.Y.Z]`
- **Appelé par** : aucun automate
- **Testé par** : `ci/actions-pinned.test.mjs`

## [`actions-pinned.test.mjs`](actions-pinned.test.mjs)

Gate — toute action GitHub tierce est épinglée par SHA de commit.

- **Lancé par** : `node.js.yml` · `npm run test:tooling` · `rerun-unacquired.yml`
- **Utilise** : `ci/action-pins.mjs`

## [`code-scanning-gate.mjs`](code-scanning-gate.mjs)

Fait ROUGIR l'analyse de code tant qu'une alerte reste ouverte sur la branche analysée.

- **Usage** : `node scripts/ci/code-scanning-gate.mjs --ref refs/heads/dev`
- **Option** `--ref` — - la branche dont on juge les alertes (défaut : `GITHUB_REF`)
- **Option** `--repo` — - `org/dépôt` (défaut : `GITHUB_REPOSITORY`)
- **Variable** `GITHUB_REF` — - posé par la forge
- **Variable** `GITHUB_REPOSITORY` — - posé par la forge
- **Variable** `GH_TOKEN` — - jeton avec `security-events: read`
- **Produit** : la liste NOMMÉE des alertes ouvertes ; sortie 1 s'il y en a, 2 s'il n'a pas pu regarder
- **Appelé par** : `codeql.yml`
- **Testé par** : `ci/code-scanning-gate.test.mjs`

## [`code-scanning-gate.test.mjs`](code-scanning-gate.test.mjs)

Gate — l'analyse de code rougit tant qu'une alerte reste ouverte.

- **Lancé par** : `npm run test:tooling` · `rerun-unacquired.yml`
- **Utilise** : `ci/code-scanning-gate.mjs`

## [`macos-on-pr.test.mjs`](macos-on-pr.test.mjs)

Gate — sur une PR, macOS ne joue que les tests unitaires et d'intégration (#1048).

- **Lancé par** : `e2e-autonomes.yml` · `memory.yml` · `node.js.yml` · `scaffold.yml` · `npm run test:tooling` · `rerun-unacquired.yml`

## [`no-cancel.test.mjs`](no-cancel.test.mjs)

Gate — aucun workflow du dépôt n'arrête de lui-même une exécution en cours.

- **Lancé par** : `node.js.yml` · `npm run test:tooling` · `rerun-unacquired.yml`

## [`rerun-unacquired.mjs`](rerun-unacquired.mjs)

Relance un run de CI dont seuls des jobs JAMAIS ATTRIBUÉS ont échoué (#1050).

- **Usage** : `GITHUB_TOKEN=… GITHUB_REPOSITORY=org/dépôt NF_RUN_ID=<run> NF_RUN_ATTEMPT=<n> node scripts/ci/rerun-unacquired.mjs`
- **Variable** `GITHUB_REPOSITORY`
- **Variable** `GITHUB_TOKEN`
- **Variable** `NF_RUN_ATTEMPT`
- **Variable** `NF_RUN_ID`
- **Appelé par** : `rerun-unacquired.yml`
- **Testé par** : `ci/rerun-unacquired.test.mjs`

## [`rerun-unacquired.test.mjs`](rerun-unacquired.test.mjs)

Gate — relance des jobs macOS jamais attribués (#1050).

- **Lancé par** : `node.js.yml` · `rerun-unacquired.yml` · `npm run test:tooling`
- **Utilise** : `ci/rerun-unacquired.mjs`

## [`retry-pull.mjs`](retry-pull.mjs)

Télécharger — une image Docker, les dépendances d'un `npm ci` — en survivant à une panne RÉSEAU passagère, et à elle seule.

- **Usage** : `node scripts/ci/retry-pull.mjs [--] docker compose -f docker/docker-compose.yml --profile keycloak pull keycloak`
- **Usage** : `node scripts/ci/retry-pull.mjs npm ci --no-audit --no-fund`
- **Appelé par** : `e2e-autonomes.yml` · `memory.yml` · `node.js.yml` · `orm.yml` · `pages.yml` · `release-smoke.yml` · `release.yml` · `scaffold.yml` · `soak.yml` · `.claude/skills/nodefony-devkit-bench/scripts/verify-generated.mjs`
- **Testé par** : `ci/retry-pull.test.mjs`

## [`retry-pull.test.mjs`](retry-pull.test.mjs)

Gate — un téléchargement (image Docker, `npm ci`) coupé par le RÉSEAU se réessaie, et lui seul (#1178).

- **Lancé par** : `node.js.yml` · `npm run test:tooling` · `rerun-unacquired.yml`
- **Utilise** : `ci/retry-pull.mjs`

## [`run-watched.mjs`](run-watched.mjs)

Lance une commande de la forge et REND LA MAIN quand elle se termine — même si un descendant détaché garde sa sortie ouverte — en nommant ce descendant.

- **Usage** : `node scripts/ci/run-watched.mjs [--idle <s>] [--] <commande…>`
- **Appelé par** : `e2e-autonomes.yml` · `memory.yml` · `node.js.yml` · `scaffold.yml`
- **Testé par** : `ci/run-watched.test.mjs`

## [`run-watched.test.mjs`](run-watched.test.mjs)

Le lanceur de la forge rend la main quand la commande finit, même si un descendant détaché garde sa sortie ouverte — et il nomme ce descendant.

- **Lancé par** : `node.js.yml` · `npm run test:tooling` · `rerun-unacquired.yml`
- **Utilise** : `ci/run-watched.mjs`
