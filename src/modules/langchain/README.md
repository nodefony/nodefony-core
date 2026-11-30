# @nodefony/langchain

Agent LangChain hébergé par Nodefony : il se sert des outils MCP de l'application

Module applicatif Nodefony — un **workspace npm**
(`src/modules/langchain/`) chargé par le
manifeste `modules` de `nodefony.config.ts` de l'app :

```ts
use("@nodefony/langchain", { enabled: true }),
```

## Configuration

- `enabled` (`boolean`, défaut `true`) — interrupteur du module.
- `greeting` (`string`, défaut `"Bonjour de langchain"`) — exemple de champ, à
  remplacer par la vôtre.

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
│   ├── service/LangchainService.ts ← la logique, injectable (`container.get("langchain")`)
│   ├── interfaces/             ← l'API publique du service
│   └── src/errors/             ← erreurs typées (code machine + contexte)
├── docs/                       ← documentation, surfacée dans Studio
└── tests/
```
