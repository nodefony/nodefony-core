# AGENTS.md — @nodefony/langchain

> Instructions agent de CE module. Standard AGENTS.md : **le fichier le plus
> proche gagne** — quand tu travailles dans ce dossier, il prime sur celui de
> l'app. Vérité COURANTE, jamais un journal : pas de dates, pas de TODO ni
> d'historique (ça vit dans `git log`) ; un fait périmé se CORRIGE.

## Rôle

Agent LangChain hébergé par Nodefony : il se sert des outils MCP de l'application

## Composants

- `index.ts` — `LangchainModule extends Module`, nom kernel `langchain`. Valide sa config à `onKernelRegister`.
- `LangchainService` — `@injectable`, nom `langchain`. `ask(question, caller, onEvent, signal?)` : ramasse les outils SERVIS à l'appelant (`collectMcpTools`), charge LangChain + `ChatOllama` au PREMIER appel (rien au boot), délègue à `runAgent`.
- `nodefony/src/ClaudeCodeChatModel.ts` — modèle LangChain servi par `claude -p` (`provider: "claude-code"`) : un processus par tour, lancé dans `os.tmpdir()` (aucun CLAUDE.md de projet), `--tools ""` + `--strict-mcp-config` (Claude Code n'exécute RIEN, LangChain exécute les outils), `--json-schema` impose `tool_calls` ou `answer`. Exécuteur injectable (`runner`) pour les tests.
- `nodefony/src/runAgent.ts` — boucle `createAgent` PURE (ni kernel ni socket) : `streamMode: ["messages", "values"]` ; réponse = dernier message de l'état final.
- `nodefony/src/toLangchainTool.ts` — `IMcpTool` → `tool()` LangChain, JSON Schema passé TEL QUEL ; exécution par `callMcpTool`, jamais `handler` en direct.
- `nodefony/mcp/mcp-tools.ts` — les outils MCP du module (`weather`), servis par la porte `/mcp` ET déclarés par `getMcpTools()` : l’agent hébergé les ramasse de là. Un outil de plus = une entrée ici.
- `McpController` + `nodefony/mcp/mcp-gate.ts` — porte MCP locale `POST /mcp`, générée par `nodefony create controller mcp --kind mcp --module langchain`.
- `LangchainController` — socket sous `/api/langchain/realtime`. Action `langchain:ask` (anonyme permis, une question à la fois par connexion, 2000 caractères max), notification ciblée `langchain:agent` (`IAgentEvent`). Le service est injecté par le constructeur (`@Inject("LangchainService")`).
- `frontend/` — entry Vite react. `AgentChat.tsx` = le chat (fil, pastilles d'outil dépliables, saisie en bas, « Nouvelle conversation » → `langchain:reset`) ; `AgentFlow.tsx` = les coulisses (React Flow 13 + dagre, même dessin que le `FlowGraph` de Studio, chiffres en direct calculés par le chat, plein écran). Les dépendances front (`@xyflow/react`, `dagre`, `@tabler/icons-react`) suivent les versions de Studio : une seule copie dans le dépôt.
- `nodefony/config/config.ts` — schéma Zod = **source unique des défauts**. `defineModuleConfig.ts` = builder pur (valide et gèle, ne retape jamais une valeur).

## Config

| Clé             | Type                        | Défaut                     | Env                         |
| --------------- | --------------------------- | -------------------------- | --------------------------- |
| `enabled`       | `boolean`                   | `true`                     | —                           |
| `provider`      | `"ollama" \| "claude-code"` | `"ollama"`                 | `NF_LANGCHAIN_PROVIDER`     |
| `claudeModel`   | `string`                    | `"haiku"`                  | `NF_LANGCHAIN_CLAUDE_MODEL` |
| `claudeCommand` | `string`                    | `"claude"`                 | —                           |
| `model`         | `string`                    | `"llama3.2:latest"`        | `NF_LANGCHAIN_MODEL`        |
| `ollamaUrl`     | `url`                       | `"http://127.0.0.1:11434"` | `NF_LANGCHAIN_OLLAMA_URL`   |
| `temperature`   | `number`                    | `0`                        | —                           |
| `systemPrompt`  | `string`                    | consigne en français       | —                           |

Chargement : `use("@nodefony/langchain", { … })` dans le `nodefony.config.ts` de
l'app. Config invalide → boot FATAL, champ nommé.

## Décisions figées

- **La logique vit dans le service**, pas dans les controllers : un controller
  traduit du HTTP/WS, un service est réutilisable (CLI, job, autre module).
- **Jamais `Nodefony.getKernel()` au top-level** d'un fichier chargé à l'import :
  le module deviendrait impossible à importer — donc à tester — sans serveur.
- Workspace npm (`modules/langchain/`) : le Kernel charge le module PAR SON
  NOM → il doit rester résolvable (symlink npm workspaces).
- **Le container DI est PROTOTYPAL** : un service posé ici est visible du
  kernel ENTIER et de chaque scope de requête (chaîne de prototypes, zéro
  copie par requête) ; ce qu'un scope `set()` meurt avec sa requête. Le scope
  courant : `RequestContext.getScope()` ; un service par requête :
  `@injectable({ name, scope: "request" })`. Ni cache de services maison, ni
  singleton maison. Réf : `node_modules/nodefony/docs/service.md`.
- **Isomorphisme** : pour tout code NAVIGATEUR de ce module, le client temps
  réel et les types du protocole s'importent du cœur (`nodefony`,
  `nodefony/client`, et la liaison de ton moteur front :
  `nodefony/react`) — jamais un client WS à la main, jamais
  un type dupliqué front/back. Réf : `node_modules/nodefony/docs/client.md` +
  `react-hooks.md`.
- **WS métier = socket Nodefony** : `nodefony create controller <nom>
--kind realtime --module langchain` (canaux + actions RPC + policies) —
  l'echo WS brut des exemples est une démo du pipeline, pas un modèle.

## Interdits sans accord

- Modifier `rolldown.config.ts` / `tsconfig.json`.
- Ajouter une dépendance npm runtime sans en peser le coût.
- Allouer par requête ce qui ne sert qu'à une minorité de requêtes (préférer
  `null` + init au premier usage), ou attacher un listener sans prévoir son retrait.

## Gotchas

- **Nom ET description d'outil dans la MÊME langue (anglais).** `weather` + description française : `llama3.2` n'appelle jamais l'outil et écrit en texte un faux appel dont le nom est la description. Mesuré, reproductible.
- `llama3.2` appelle parfois un outil sans raison (« qui es-tu ? » → `weather`) : la consigne n'y peut rien. Ce qui doit être GARANTI (qui a droit à quel outil) vit à la collecte, pas dans le prompt.
- L'appelant de l'agent n'a AUCUN scope (pas de jeton délégué) : un outil à `scopes` reste retenu pour tous. Comment un agent hébergé hérite des droits de l'utilisateur n'est pas tranché.
- Le client parti, la boucle s'arrête : `ask(params, call)` déclare l'appel en cours et passe `call.signal` à `agent.ask` (abandon du client, socket fermée, arrêt de l'application). Retirer le second paramètre rend l'action non annulable, sans erreur.
- Ne pas redéclarer `options` dans le service (la classe `Service` l'assigne via `super()`).
- Ajouter un controller/front : `nodefony create controller|front <nom> --module langchain` (câble l'`index.ts` seul).
- Ajouter une commande CLI : `nodefony create command <action> --module @nodefony/langchain` → `nodefony langchain:<action>` (le préfixe est ajouté seul, le `this.addCommand(…)` aussi).
- Ajouter un service : `nodefony create service <Nom> --module @nodefony/langchain` (câble le `@services([…])` seul). Un service Nodefony est `@injectable()` + `extends Service` — une classe à méthodes `static` compile mais reste invisible au conteneur.
- Build : `rolldown` → `dist/index.js` (chargé par le Kernel). En dev, le superviseur rebuild tout seul.

## Gates avant commit

```bash
npm run typecheck && npm test && npm run build
```
