# AGENTS.md — @nodefony/notification

> Instructions agent de CE module. Standard AGENTS.md : **le fichier le plus
> proche gagne** — quand tu travailles dans ce dossier, il prime sur celui de
> l'app. Vérité COURANTE, jamais un journal : pas de dates, pas de TODO ni
> d'historique (ça vit dans `git log`) ; un fait périmé se CORRIGE.

## Rôle

Joindre un utilisateur — envoi direct par canal ou notification routée, rangée en base avant l'envoi

## Composants

- `index.ts` — `NotificationModule extends Module`, nom kernel `notification`. Valide sa config à `onKernelRegister`.
- `NotificationService` — `@injectable`, nom `notification`. Se récupère par `container.get("notification")`.
- `nodefony/config/config.ts` — schéma Zod = **source unique des défauts**. `defineModuleConfig.ts` = builder pur (valide et gèle, ne retape jamais une valeur).

## Config

| Clé        | Type      | Défaut                      |
| ---------- | --------- | --------------------------- |
| `enabled`  | `boolean` | `true`                      |
| `greeting` | `string`  | `"Bonjour de notification"` |

Chargement : `use("@nodefony/notification", { … })` dans le `nodefony.config.ts` de
l'app. Config invalide → boot FATAL, champ nommé.

## Décisions figées

- **La logique vit dans le service**, pas dans les controllers : un controller
  traduit du HTTP/WS, un service est réutilisable (CLI, job, autre module).
- **Jamais `Nodefony.getKernel()` au top-level** d'un fichier chargé à l'import :
  le module deviendrait impossible à importer — donc à tester — sans serveur.
- Workspace npm (`modules/notification/`) : le Kernel charge le module PAR SON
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
  `nodefony/angular`) — jamais un client WS à la main, jamais
  un type dupliqué front/back. Réf : `node_modules/nodefony/docs/client.md` +
  `angular-services.md`.
- **WS métier = socket Nodefony** : `nodefony create controller <nom>
--kind realtime --module notification` (canaux + actions RPC + policies) —
  l'echo WS brut des exemples est une démo du pipeline, pas un modèle.

## Interdits sans accord

- Modifier `rolldown.config.ts` / `tsconfig.json`.
- Ajouter une dépendance npm runtime sans en peser le coût.
- Allouer par requête ce qui ne sert qu'à une minorité de requêtes (préférer
  `null` + init au premier usage), ou attacher un listener sans prévoir son retrait.

## Gotchas

- Ne pas redéclarer `options` dans le service (la classe `Service` l'assigne via `super()`).
- Ajouter un controller/front : `nodefony create controller|front <nom> --module notification` (câble l'`index.ts` seul).
- Offrir un outil à un agent IA : `nodefony create controller mcp --kind mcp --module notification` → porte `POST /mcp`, `nodefony/mcp/mcp-tools.ts` (un outil = une entrée) et son test — jamais un outil MCP écrit à la main. Pour que l'agent de code du développeur les voie aussi : `getMcpTools(): IMcpTool[] { return mcpTools; }` dans `index.ts`.
- Ajouter une commande CLI : `nodefony create command <action> --module @nodefony/notification` → `nodefony notification:<action>` (le préfixe est ajouté seul, le `this.addCommand(…)` aussi).
- Ajouter un service : `nodefony create service <Nom> --module @nodefony/notification` (câble le `@services([…])` seul). Un service Nodefony est `@injectable()` + `extends Service` — une classe à méthodes `static` compile mais reste invisible au conteneur.
- Build : `rolldown` → `dist/index.js` (chargé par le Kernel). En dev, le superviseur rebuild tout seul.

## Gates avant commit

```bash
npm run typecheck && npm test && npm run build
```
