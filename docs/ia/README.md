---
lang: fr
module: global
topic: ia-index
audience: [developer]
tags: [ia, agentic, llm, mcp, rag, vision, index]
status: stable
updated: 2027-01-02
---

# Documentation IA — Nodefony

> **Source unique de la vision et du travail IA du framework.** Toute la connaissance IA
> (vision, décisions, retex, références) vit dans ce dossier — rien ailleurs. Les mémoires IA
> de session ne font que **pointer** ici.

## Index

<!-- prettier-ignore -->
| Document | Rôle |
| --- | --- |
| [`livre-blanc-couche-ia.md`](livre-blanc-couche-ia.md) | **Source unique de la vision IA** : mission, cas d'usage, deux niveaux, capacités, invariants, gouvernance/AI Act, décisions, état réel (LIVRÉ / DÉCIDÉ / VISION, une preuve par ligne), feuille de route par version. |
| `livre-blanc-couche-ia.html` | Le livre blanc à lire et à partager (figures, imprimable en PDF). **Généré** : corriger le `.md`, puis `node scripts/generate/white-paper.mjs`. |

## Décisions liées (registre ADR)

- [`../adr/0004-inference-llm-backend-supervise.md`](../adr/0004-inference-llm-backend-supervise.md) — inférence LLM orchestrée (backend supervisé), jamais embarquée dans le cœur.
- [`../adr/0017-ai-mecanique-mcp-hors-du-coeur.md`](../adr/0017-ai-mecanique-mcp-hors-du-coeur.md) — la mécanique MCP dans `@nodefony/ai` ; une porte se déclare, aucune route montée.
- [`../adr/0033-hote-d-agents-normes-comme-frontieres.md`](../adr/0033-hote-d-agents-normes-comme-frontieres.md) — aucun moteur d'agent publié ; une voie d'outils gouvernée, les normes comme frontières.

## Règle

La vision IA **repose uniquement** sur ce dossier (décision 2026-05-29). Les anciens docs
racine (`VISION_IA.md`, `PLAN_AGENTIC.md`, `IA_STATUS.md`, `CLAUDE_IA.md`, `VISION.md`,
`CONTINUE_WITH_CLAUDE_CODE.md`) ont été consolidés ici puis supprimés. Toute nouvelle vision,
décision ou retex IA s'écrit ici — et la mémoire IA s'y indexe, sans dupliquer.
