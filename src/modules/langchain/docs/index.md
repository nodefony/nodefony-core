---
module: "@nodefony/langchain"
topic: overview
audience: [human, ai]
tags: [module]
status: draft
---

# langchain

> Agent LangChain hébergé par Nodefony : il se sert des outils MCP de l'application

Cette page est **surfacée dans Studio** (onglet Docs du module) : ce que vous écrivez ici,
l'équipe le lit dans l'admin, sans quitter l'application.

## Ce que fait le module

À remplir : le problème que ce module résout, et pour qui.

## Configuration

Le module se charge et se configure depuis le manifeste de l'app (`nodefony.config.ts`) :

```ts
use("@nodefony/langchain", {
  enabled: true,
  greeting: "Bonjour",
}),
```

Les clés disponibles, leurs types et leurs défauts viennent du schéma Zod
(`nodefony/config/config.ts`) — c'est la **source unique** : la doc, la validation au boot et
le formulaire d'édition de Studio en dérivent tous les trois.

## Service

`LangchainService` est injectable sous le nom `langchain` :

```ts
const svc = container.get<LangchainService>("langchain");
svc.status(); // { ready: true }
```

## À suivre

- Les routes exposées (une fois vos controllers écrits).
- Les décisions d'architecture qui méritent d'être expliquées plutôt que devinées.
