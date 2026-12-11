---
title: "nodefony-frontend-dev — fiche de skill"
navTitle: nodefony-frontend-dev
lang: fr
audience: [developer]
topic: skills
status: stable
updated: 2026-12-11
generated: .claude/skills/nodefony-skill/scripts/skills-doc.mjs
source: ".claude/skills/nodefony-frontend-dev/SKILL.md"
---

# `nodefony-frontend-dev`

> Kit de dev FRONT de Nodefony — full-stack côté client : isomorphisme (`nodefony` partagé front/back), socket client (`NodefonySocket`, hooks React), builder Vite + HMR (`@nodefony/frontend`, React/Vue/Angular), data-plane BFF (`ApiClient`/`useResource`), connexion sans interface (`NodefonyLogin`), RBAC isomorphe, ergonomie/a11y/perf (bundlés offline), et vérification d'une modif front — sans navigateur (transform Vite en `curl`, purge du prébundle) ou à l'écran → `nodefony-browser`.

📍 [Documentation](../index.md) › [Outillage agents](../outillage-agents.md) › **nodefony-frontend-dev**

> [!TIP]
> 🟢 **Conforme** au standard [Agent Skills](https://agentskills.io/specification.md) — _Anthropic (standard ouvert)_.
> ℹ️ **6/6** contrôles normatifs (MUST) · 🛡️ **3/3** projet · 💡 **1/1** recommandé (SHOULD) · 🏷️ `v1.3.2`.

> [!NOTE]
> Fiche **générée** par `.claude/skills/nodefony-skill/scripts/skills-doc.mjs` à partir du `SKILL.md`. Ne pas l'éditer :
> corriger le skill, puis régénérer.

| | |
| --- | --- |
| Version | `1.3.2` |
| Famille | Développer le framework |
| Corps | 117 lignes |
| Coût d'activation | ~3 481 tokens (le corps est chargé à l'invocation) |
| Description | 990 / 1024 caractères |
| Déclencheurs | 21 |
| Ressources `references/` | 6 page(s), 17 fichiers au total |
| Scripts | 1 |
| Conformité | ✅ conforme au standard |

## Ce qu'il fait

Kit de dev FRONT de Nodefony — full-stack côté client : isomorphisme (`nodefony` partagé front/back), socket client (`NodefonySocket`, hooks React), builder Vite + HMR (`@nodefony/frontend`, React/Vue/Angular), data-plane BFF (`ApiClient`/`useResource`), connexion sans interface (`NodefonyLogin`), RBAC isomorphe, ergonomie/a11y/perf (bundlés offline), et vérification d'une modif front — sans navigateur (transform Vite en `curl`, purge du prébundle) ou à l'écran → `nodefony-browser`. Studio → `nodefony-studio-dev` ; scaffold front → `nodefony-create-frontend-module` ; back → `nodefony-framework-dev`.

## Prérequis

Ce que le décor doit fournir pour que ses scripts disent quelque chose : **serveur UP**.

## Skills voisins

Ce skill en nomme d'autres — pour déléguer, ou pour dire ce qu'il ne fait pas :

[`browser`](nodefony-browser.md) · [`create-frontend-module`](nodefony-create-frontend-module.md) · [`framework-dev`](nodefony-framework-dev.md) · [`rfc`](nodefony-rfc.md) · [`security-review`](nodefony-security-review.md) · [`studio-dev`](nodefony-studio-dev.md)

## Quand il se déclenche

Formulations qui doivent conduire à l'**invoquer** (et non à lire ses fichiers) :

`dev front nodefony` · `page de connexion` · `formulaire de login` · `isomorphisme` · `socket client` · `NodefonySocket` · `useNodefony` · `hooks realtime` · `HMR` · `Vite nodefony` · `ApiClient` · `useResource` · `data plane front` · `BFF` · `RBAC front` · `accessibilité front` · `perf front` · `vérifie le front` · `ma modif front passe ?` · `transform Vite` · `prébundle Vite périmé`

## Ce que contient le corps

- 🔗 Paire POLYMORPHE front ⇄ back (co-évolution OBLIGATOIRE)
- 1. Quand l'utiliser / quand passer la main
- 2. 🚨 RÈGLES ABSOLUES front (non négociables)
- 3. Référence — `references/` (chargé À LA DEMANDE)
- 4. Gates qualité front (AVANT de dire « fait »)
- Réfs

## Références (chargées à la demande)

Détail déporté hors du corps — chargé seulement quand la tâche l'exige (divulgation progressive).

| Fichier | Ce qu'il couvre | Lignes |
| --- | --- | --: |
| `references/build-hmr.md` | Référence — Builder & HMR Vite (@nodefony/frontend) | 765 |
| `references/data-bff.md` | Consommer le data-plane BFF (front Nodefony) | 245 |
| `references/front-quality.md` | Qualité front (Nodefony) — temps réel calme · perf CSS · a11y · sécu | 154 |
| `references/isomorphic.md` | Cœur isomorphe nodefony côté navigateur | 271 |
| `references/patterns.md` | Patterns d'écran front (Nodefony) — framework-agnostique | 168 |
| `references/realtime-client.md` | NodefonySocket & hooks React (nodefony/client, nodefony/react) | 711 |

_(+ 11 fichiers dans des sous-dossiers : specs et normes bundlées hors ligne.)_

## Scripts embarqués

Rôle, invocation, options et variables d'environnement — **extraits du source** de chaque
script, donc toujours à jour après régénération.

| Script | Rôle | Options | Variables d'environnement |
| --- | --- | --- | --- |
| `scripts/vite-host-startup.mjs` | Mesure le démarrage d'un hôte Vite de développement, famille par famille : temps jusqu'à « prêt », mémoire, puis première transformation de chaque entrée — le coût qu'une famille ferait payer aux autres si elle partageait leur instance (#1176). | `--child` `--cl` `--runs` `--states` `--variants` | — |

**Invocation telle que documentée dans chaque script :**

```bash
node .claude/skills/nodefony-frontend-dev/scripts/vite-host-startup.mjs --runs 5
```

### Détail des scripts auto-documentés

#### `scripts/vite-host-startup.mjs`


```bash
node .claude/skills/nodefony-frontend-dev/scripts/vite-host-startup.mjs --runs 5
```

## Conformité au standard Agent Skills

> [!NOTE]
> **Standard [Agent Skills](https://agentskills.io/specification.md)** — Anthropic (standard ouvert).
> **Nature** — ℹ️ _normatif_ : règle **MUST** du standard, un client conforme la refuse ;
> _recommandé_ : **SHOULD** des best-practices ; _projet_ : contrôle propre à Nodefony. La colonne
> _Règle_ cite la source exacte de chaque contrôle.

| Contrôle | Nature | État | Mesure | Règle (source) |
| --- | :---: | :---: | --- | --- |
| name conforme et égal au dossier | ℹ️ normatif | ✅ |  | spec § name : 1-64 car., minuscules alphanumériques + `-`, ni au bord ni consécutifs, = nom du dossier |
| en-tête analysable par un vrai parseur YAML | ℹ️ normatif | ✅ |  | spec § frontmatter : « YAML frontmatter » — un en-tête que YAML refuse n'est pas rendu par GitHub, alors que le parseur de l'agent, tolérant, l'accepte sans un mot |
| description de 1 à 1024 caractères | ℹ️ normatif | ✅ | 990 | spec § description : 1-1024 car., non vide (quoi + quand) |
| aucun champ hors standard | ℹ️ normatif | ✅ |  | spec § frontmatter : seuls `name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools` (version → `metadata.version`) |
| compatibility ≤ 500 caractères (si présent) | ℹ️ normatif | ✅ | absent | spec § compatibility : 1-500 car. si fourni |
| dossier de ressources nommé `references/` | ℹ️ normatif | ✅ |  | spec § resources : le dossier de détail se nomme `references/` (pluriel) |
| aucun renvoi vers un skill inexistant | projet | ✅ |  | Nodefony : un renvoi vers un skill fusionné/retiré envoie dans le vide |
| aucun renvoi vers une ressource inexistante | projet | ✅ |  | Nodefony : un renvoi `references/x.md` vers un fichier absent envoie l'agent dans le vide |
| aucun numéro de ticket dans la prose | projet | ✅ |  | Nodefony : un numéro d'issue est un pointeur MORT dans un skill — la règle s'y écrit intemporelle (anti-journal) |
| corps < 500 lignes | recommandé | ✅ | 117 | best-practices : corps court (index) + détail en `references/` (divulgation progressive) |

_Le validateur officiel `skills-ref validate` couvre les règles normatives ; ce gate y ajoute les contrôles projet et un rappel des recommandations._

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Fiches des skills](index.md) · [Outillage agents](../outillage-agents.md)
- **Le skill lui-même** : `.claude/skills/nodefony-frontend-dev/SKILL.md` — c'est lui qu'on édite, pas cette fiche.
