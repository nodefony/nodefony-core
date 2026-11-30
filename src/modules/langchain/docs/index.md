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

Il héberge un agent LangChain.js dans l'application. L'agent ne voit pas le
monde : il appelle les **outils MCP de l'application**, et seulement ceux que
l'appelant a le droit d'appeler — Nodefony fait le serveur et la gouvernance,
LangChain fait l'IA.

La page `/langchain` pose une question par la socket Nodefony ; le texte de
l'agent et chaque outil qu'il appelle s'affichent en direct.

## Configuration

Le module se charge et se configure depuis le manifeste de l'app (`nodefony.config.ts`) :

```ts
use("@nodefony/langchain", {
  model: "llama3.2:latest", // un modèle Ollama qui sait appeler des outils
}, { policy: "dev" }),
```

Les clés disponibles, leurs types et leurs défauts viennent du schéma Zod
(`nodefony/config/config.ts`) — c'est la **source unique** : la doc, la validation au boot et
le formulaire d'édition de Studio en dérivent tous les trois.

## Service

`LangchainService` est injectable sous le nom `langchain` :

```ts
const svc = container.get<LangchainService>("langchain");
svc.status(); // { ready: true, model: "llama3.2:latest" }
await svc.ask("Météo à Lyon ?", caller, (event) => console.log(event));
```

## Socket

| Nom               | Sens                       | Contenu                                      |
| ----------------- | -------------------------- | -------------------------------------------- |
| `langchain:ask`   | action (requête → réponse) | `{ question }` → `{ text, tools }`           |
| `langchain:agent` | notification, CETTE page   | `token`, `tool-call`, `tool-result` (au fil) |
| `langchain:ping`  | action                     | `{ pong, ts, pid }`                          |

## Tester sans modèle

`runAgent` est une fonction pure : un test lui passe `fakeModel()` de
LangChain, sans réseau ni clé, et vérifie que l'outil de l'application a
vraiment tourné (`tests/agent.test.ts`).
