# @nodefony/langchain

Agent LangChain hébergé par Nodefony : il se sert des outils MCP de l'application

Module applicatif Nodefony — un **workspace npm**
(`src/modules/langchain/`) chargé par le
manifeste `modules` de `nodefony.config.ts` de l'app :

```ts
use("@nodefony/langchain", {}, { policy: "dev" }),
```

## Ce que montre le module

Un agent LangChain.js vit DANS l'application et se sert de ses outils MCP —
ceux que l'appelant a le droit d'appeler. Page : `/langchain`.

1. La page envoie la question par la socket Nodefony (`langchain:ask`).
2. `LangchainService` ramasse les outils servis à CET appelant
   (`collectMcpTools`, la règle de la porte MCP), et fait tourner l'agent.
3. Chaque outil passe par `callMcpTool` : refus des arguments inconnus, scopes
   exigés par l'appel — la même voie que la porte MCP, jamais le handler en direct.
4. Le texte et les appels d'outils reviennent à la page en direct
   (notification `langchain:agent`).

L'outil `weather` est un outil MCP ordinaire de l'application
(`getMcpTools()`) : l'agent hébergé et tout agent extérieur passé par la porte
MCP s'en servent, sans une ligne de plus. Il interroge
[Open-Meteo](https://open-meteo.com) (gratuit hors usage commercial, sans clé ;
licence CC BY 4.0, d'où la source citée dans chaque relevé) : il faut donc le
réseau. Un échec — ville inconnue, service en panne, 8 s sans réponse — revient
à l'agent en texte, qu'il rapporte. Les tests, eux, ne touchent jamais le
réseau : ils prennent l'outil branché sur un faux service
(`tests/helpers/offlineWeather.ts`).

Deux cerveaux au choix (`provider`), l'agent et ses outils ne changent pas :

- `ollama` (défaut) — [Ollama](https://ollama.com) en local, avec un modèle qui
  sait appeler des outils (`ollama pull llama3.2`) ;
- `claude-code` — `claude -p`, Claude Code installé et connecté sur le poste
  (mode de développement : il consomme l'abonnement de qui le lance).

> ⚠️ **`claude-code` : jamais en production, ni pour servir d'autres
> personnes.** Les [conditions d'Anthropic](https://code.claude.com/docs/en/legal-and-compliance)
> interdisent à une application de faire passer les demandes de ses
> utilisateurs par un abonnement claude.ai (Free, Pro, Max) : un produit
> s'authentifie par une clé d'API de la Claude Console. Ce provider sert la
> démonstration et le développement sur votre poste, avec votre compte. Claude
> Code est sous licence propriétaire : le module ne l'embarque pas, il lance
> l'exécutable que vous avez installé.

Sans le provider choisi, les tests passent (modèle factice) mais la page
répond une erreur.

## Configuration

| Clé             | Défaut                     | Variable                    |
| --------------- | -------------------------- | --------------------------- |
| `enabled`       | `true`                     | —                           |
| `provider`      | `"ollama"`                 | `NF_LANGCHAIN_PROVIDER`     |
| `claudeModel`   | `"haiku"`                  | `NF_LANGCHAIN_CLAUDE_MODEL` |
| `claudeCommand` | `"claude"`                 | —                           |
| `model`         | `"llama3.2:latest"`        | `NF_LANGCHAIN_MODEL`        |
| `ollamaUrl`     | `"http://127.0.0.1:11434"` | `NF_LANGCHAIN_OLLAMA_URL`   |
| `temperature`   | `0`                        | —                           |
| `systemPrompt`  | consigne en français       | —                           |

La source unique est le schéma Zod de `nodefony/config/config.ts` : c'est lui qui porte
les défauts, les descriptions et la validation. Une clé inconnue ou mal typée fait échouer
le **boot**, en nommant le champ fautif.

## Développer

```bash
npm run build       # rolldown → dist/ (le Kernel charge dist/index.js)
npm run typecheck   # tsgo --noEmit
npm test            # vitest
```

En développement, le serveur (`npm run dev` à la racine de l'app) surveille les sources et
reconstruit tout seul : pas besoin de builder à la main à chaque changement.

## Ajouter des briques

Depuis la **racine de l'app** :

```bash
nodefony create controller articles --module langchain   # HTTP + WebSocket
nodefony create front dashboard --module langchain       # page Vite (React/Vue/Angular)
```

Les deux commandes câblent elles-mêmes l'`index.ts` du module.

## Structure

```
modules/langchain/
├── index.ts                    ← la classe Module (controllers, services, config)
├── nodefony/
│   ├── config/config.ts        ← schéma Zod = source unique des défauts
│   ├── config/defineModuleConfig.ts ← builder pur (valide, gèle)
│   ├── service/LangchainService.ts ← l'agent, injectable (`container.get("langchain")`)
│   ├── controllers/LangchainController.ts ← socket : `langchain:ask`, `langchain:ping`
│   ├── controllers/McpController.ts ← porte MCP locale `POST /langchain/mcp` (générée : `--kind mcp`)
│   ├── mcp/mcp-tools.ts        ← les outils MCP (`weather`) : porte ET agent hébergé
│   ├── interfaces/             ← l'API publique du service, les événements de l'agent
│   └── src/
│       ├── runAgent.ts         ← la boucle LangChain, pure (testable au modèle factice)
│       ├── toLangchainTool.ts  ← outil MCP → outil LangChain, via `callMcpTool`
│       └── errors/             ← erreurs typées (code machine + contexte)
├── docs/                       ← documentation, surfacée dans Studio
└── tests/
```
