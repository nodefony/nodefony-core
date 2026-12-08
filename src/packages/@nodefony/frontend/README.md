# @nodefony/frontend

<!-- nf-en:begin — GÉNÉRÉ par scripts/generate/readmes.mjs depuis la description du package.json — ne pas éditer ici. -->

> **@nodefony/frontend** — Builds and hot-reloads the frontends of each Nodefony module with built-in Vite: React, Vue, Angular and Svelte. Part of [Nodefony](https://nodefony.net/), the fullstack Node.js framework with HTTP and WebSocket in one context, binary CBOR realtime, gRPC and MCP for AI agents. [Documentation](https://nodefony.net/docs/modules/frontend/).

<!-- nf-en:end -->

Builder frontend Nodefony — supervise [Vite](https://vite.dev/) dans un process séparé pour transpiler les frontends de tes modules (React 19, Vue 3, Angular, vanilla TS).

> Audience : développeur Nodefony qui ajoute son **premier frontend** à un module existant. Tu connais déjà `Module`, `Service`, `Controller`. Si non, lis d'abord le [CLAUDE.md racine](https://github.com/nodefony/nodefony-core/blob/main/CLAUDE.md).

---

## Pourquoi un process séparé ?

Vite a besoin d'un event-loop et d'un tas V8 pour compiler/HMR. L'exécuter **in-proc** dans le serveur Nodefony bloque les requêtes pendant les rebuilds. Chaque famille Vite tourne donc dans son **hôte** : un petit process Node, lancé par `fork`, qui démarre Vite par son API (`createServer`) et rapporte au superviseur qu'il est prêt, et sur quel port. Rien n'est deviné en lisant la sortie de Vite :

- Crash Vite ≠ crash Nodefony
- Compilation Vite ≠ latence event-loop Nodefony
- HMR WebSocket de Vite relayé par Nodefony, sur l'origine de la page
- Auto-restart en cas de mort de l'hôte (résilience built-in)
- Serveur tué net → l'hôte perd son canal et s'arrête : aucun Vite orphelin

---

## Quickstart — ajouter un frontend à ton module

### 1. Activer `@nodefony/frontend` dans l'app

Dans `nodefony.config.ts` :

```ts
export default defineConfig(() => ({
  modules: [
    "@nodefony/http",
    "@nodefony/framework",
    "@nodefony/frontend", // ← avant ton module consumer
    "@nodefony/mon-module",
  ],
}));
```

> **Ordre important** : `@nodefony/frontend` doit être déclaré AVANT les modules qui appellent `registerEntry()` — sinon le service `frontend` n'existe pas dans le DI Container au moment du `onKernelBoot()` du consumer.

### 2. Installer les peer deps

```bash
npm i -D vite @vitejs/plugin-react   # react19 / react-dom
# ou
npm i -D vite @vitejs/plugin-vue     # vue3
```

### 3. Déclarer ton frontend dans le module consumer

```ts
import { Kernel, Module } from "nodefony";
import { controllers } from "@nodefony/framework";
import type { FrontendService } from "@nodefony/frontend";
import config from "./nodefony/config/config";
import MyController from "./nodefony/controller/MyController";

@controllers([MyController])
class MyModule extends Module {
  constructor(kernel: Kernel) {
    super("my-module", kernel, import.meta.url, config);
  }

  override async onKernelBoot(): Promise<this> {
    const svc = this.kernel?.container?.get("frontend") as
      FrontendService | undefined;
    svc?.registerEntry(this, {
      type: "react19", // | "vanilla"
      entry: "./frontend/src/main.tsx", // relatif au module
      root: "./frontend", // contient index.html
      outDir: "./public/dist", // pour la prod build
      name: "my-module", // nom logique (entryName)
    });
    return this;
  }
}
```

### 4. Créer le frontend Vite

```
src/modules/my-module/frontend/
├── index.html                    ← (peut être absent — Nodefony rend la page elle-même)
├── src/
│   ├── main.tsx                  ← entry point (React 19 ici)
│   └── App.tsx
```

`main.tsx` standard :

```tsx
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("#root not found");
createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
```

### 5. Rendre la page depuis un Controller

```ts
import { Controller, route, controller } from "@nodefony/framework";
import { Context } from "@nodefony/http";
import type { FrontendService } from "@nodefony/frontend";

@controller("/my-route")
class MyController extends Controller {
  constructor(context: Context) {
    super("MyController", context);
  }

  @route("my-react", { path: "/" })
  renderReact(): unknown {
    this.setContextHtml();
    const svc = this.context?.container?.get("frontend") as
      FrontendService | undefined;

    // Rien à faire pour la CSP : en développement, le service déclare les
    // origines Vite au firewall (`@nodefony/security`), qui émet UN seul
    // en-tête. Un controller qui le réécrirait écraserait le nonce.

    // Le nonce CSP de la requête est propagé au rendu : sans lui,
    // `script-src 'nonce-…'` bloque les balises. En développement, les URLs
    // vers Vite sont relatives à la page (`/_vite/<famille>/…`) : un poste et
    // un navigateur en conteneur sont servis en même temps, sans configuration.
    const viteTags =
      svc?.renderTags("my-module", this.context?.cspNonce) ??
      "<!-- @nodefony/frontend not started -->";

    return this.render(`<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>My App</title>
    ${viteTags}
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`);
  }
}
```

### 6. Lancer le serveur dev

```bash
npx nodefony development
```

Le superviseur Vite démarre automatiquement sur l'event `onServersReady` du kernel (après que les 4 serveurs Nodefony écoutent). Tu verras dans le syslog :

```
INFO frontend : registered entry: my-module (react19) from "my-module"
INFO frontend : vite [default] ready on 127.0.0.1:5173
```

Va sur `https://127.0.0.1:5152/my-route/` — Nodefony rend l'HTML, et relaie à Vite tout ce qui passe sous `/_vite/<famille>/` (modules, styles, socket du rechargement à chaud). Le navigateur ne voit qu'**une** origine : un seul certificat, pas de contenu mixte. HMR fonctionne en édition de `App.tsx`.

Pour ouvrir la page depuis un téléphone du réseau local : `NF_BIND_ALL=true` (application générée), puis `https://<IP-de-ta-machine>:5152/my-route/` — détail dans la [documentation du module](docs/index.md#-hors-de-la-boucle-locale--téléphone-conteneur-réseau).

---

## Config complète

Dans le `config.ts` de **ton app** ou de **ton module** :

```ts
const config = {
  "module-frontend": {
    devHost: "127.0.0.1", // écoute de Vite — boucle locale, Nodefony le relaie
    devPort: 5173, // port Vite interne (incrémenté si occupé)
    autoStartInDevelopment: true, // démarre Vite en env=development
    pipeViteLogs: true, // logs Vite dans syslog Nodefony
    precompress: true, // build : variantes .br/.gz servies selon Accept-Encoding

    // Variables d'env passées à Vite (les VITE_* sont exposées au browser)
    viteEnv: {
      VITE_API_BASE: "/api/v1",
    },

    // Résilience supervisor
    resilience: {
      autoRestart: true, // restart sur crash
      maxRestarts: 5, // plantages en rafale avant abandon
      restartBackoffBaseMs: 500, // backoff exponentiel
      restartBackoffMaxMs: 8_000,
      healthCheckIntervalMs: 30_000, // preuve de vie par le canal de l'hôte (0 = off)
      healthCheckFailureThreshold: 3, // preuves manquées avant restart
      portRetryAttempts: 3, // port+1, port+2… si le port est pris
    },
  },
};
```

Tout est optionnel — les defaults fonctionnent out-of-the-box.

---

## Events du supervisor

`FrontendService` est un `Service` Nodefony (donc un `EventEmitter`). Tu peux écouter :

| Event               | Payload                 | Quand                                          |
| ------------------- | ----------------------- | ---------------------------------------------- |
| `frontend:starting` | `{ entries }`           | Juste avant le lancement des hôtes Vite        |
| `frontend:ready`    | `IViteSupervisorStatus` | Au moins une famille a rapporté « prêt »       |
| `frontend:error`    | `Error`                 | Aucune famille n'a pu démarrer                 |
| `frontend:stopped`  | (rien)                  | Après `stop()` propre (hôtes arrêtés et morts) |

Exemple :

```ts
const svc = kernel.container.get("frontend") as FrontendService;
svc.on("frontend:ready", (status) => {
  console.log(`Vite up on ${status.host}:${status.port}`);
});
```

---

## API publique du service

```ts
interface IFrontendService {
  listEntries(): ReadonlyArray<IResolvedFrontendEntry>;
  status(): IViteSupervisorStatus;
  statusAll(): ReadonlyArray<{ family: string; status: IViteSupervisorStatus }>;
  startDev(): Promise<void>; // appelé auto par onServersReady
  stopDev(): Promise<void>;
  // vite.build() par entrée ; bilan construits / ignorés / en échec
  build(opts?: { force?: boolean }): Promise<IFrontendBuildResult>;
  // `nonce` = `Context.cspNonce` ; en développement, les URLs vers Vite sont
  // relatives à la page (`/_vite/<famille>/…`).
  renderTags(entryName, nonce?): string;
  renderDocument(entryName, nonce?): string;
  assetUrl(path): string;
}
```

`registerEntry(module, declaration)` est porté par la classe `FrontendService`, pas par l'interface.

---

## Troubleshooting

### Page blanche, scripts bloqués par CSP

En développement, le service déclare son fragment CSP au pare-feu (`@nodefony/security`) une fois
Vite prêt — sans aucune origine, tout passe par celle de la page — et ce dernier émet UN seul
en-tête CSP avec le nonce de la requête. Vérifie que tu passes
`this.context?.cspNonce` à `svc.renderTags(…)` / `renderDocument(…)`, et ne réécris jamais l'en-tête
dans le contrôleur : tu écraserais le nonce.

### `Unexpected token '<'` sur `fetch("/api/...")`

La page est ouverte sur le port de Vite, qui sert son SPA-fallback HTML pour les routes inconnues. Ouvre-la par Nodefony : le `fetch` part alors vers lui, sur l'origine de la page. Il n'y a pas de proxy d'API à déclarer — `apiProxyPaths` et les options `backendHost`/`backendPort`/`backendProtocol` ont été retirés.

### `@vitejs/plugin-react can't detect preamble`

Le `TemplateHelper` injecte automatiquement le preamble React Fast Refresh pour les entries `type: "react19"`. Si tu vois cette erreur, vérifie que tu utilises bien `svc.renderTags("entry-name")` au lieu d'injecter les `<script>` à la main.

### Vite démarre sur un autre port que `devPort`

Le port configuré est pris. Le supervisor retry automatiquement sur `port+1`, `port+2` (option `portRetryAttempts`). Vérifie le port résolu via `svc.status().port` — il vaut `null` tant qu'aucun port n'a été résolu, jamais le port demandé : un port qu'on espère n'est pas un port qui sert.

### Le navigateur alerte sur le certificat de développement

Accepte-le **une** fois sur la page : modules et socket passent par la même origine, donc par le même certificat. Ou installe la CA root Nodefony : `nodefony/config/certificates/ca/nodefony-root-ca.crt.pem` dans ton trousseau.

### Connexion refusée depuis un téléphone

En développement, l'application n'écoute que la boucle locale. `NF_BIND_ALL=true` l'ouvre au réseau local (application générée) — à réserver à un réseau de confiance.

### Vite crash en boucle (`max restarts reached`)

Le superviseur abandonne après `maxRestarts` (default 5). Regarde les lignes `[vite]` du syslog pour la cause. Augmente `maxRestarts` ou fix le source du crash.

---

## Tests

```bash
npm test                     # unit — générateur, hôte Vite (sur un double de Vite)
npm run test:integration     # intégration — vrai hôte, vraie Vite
```

Les tests d'intégration nécessitent `vite` installé (déjà en devDependencies du repo).

---

## Architecture (résumé)

```
Module consumer
   │ onKernelBoot()
   ↓
FrontendService.registerEntry()       ← collecte les frontends à transpiler
   │
Kernel "onServersReady"               ← 4 servers Nodefony écoutent
   ↓
FrontendService.startDev()
   ↓
ViteProcessSupervisor.start()
   ├─ écrit vite.config.generated.mjs s'il a changé (base /_vite/<famille>/)
   ├─ monte /_vite/<famille>/ sur le proxy inverse de @nodefony/http
   └─ HostHolder (cœur) lance l'hôte viteHost par fork
         ├─ sonde le port, prend le suivant s'il est pris
         ├─ createServer({ configFile, clearScreen:false, forwardConsole:false })
         ├─ listen → rapporte « prêt » + port réel par le canal → state = "ready"
         └─ preuve de vie périodique ; relance avec recul si l'hôte meurt

Browser GET /my-route/
   │
Nodefony rend HTML + svc.renderTags() injecte:
   <script type="module">  preamble React Fast Refresh
   <script src="/_vite/default/@vite/client">
   <script src="/_vite/default/src/main.tsx">   (hors de la racine Vite : /@fs/…)

Browser → Nodefony (5152) /_vite/… → relais → Vite 127.0.0.1:5173 (assets + HMR WSS)
Browser → Nodefony (5152) /api/…  → ton contrôleur, sans proxy
```

Détails internes (dans le dépôt) : voir [`CLAUDE.md`](https://github.com/nodefony/nodefony-core/blob/main/src/packages/@nodefony/frontend/CLAUDE.md) et [`MEMORY.md`](https://github.com/nodefony/nodefony-core/blob/main/src/packages/@nodefony/frontend/MEMORY.md).
