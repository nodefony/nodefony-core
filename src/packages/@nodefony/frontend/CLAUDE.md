# CLAUDE.md — @nodefony/frontend

## Docs liées

- [`MEMORY.md`](./MEMORY.md) — internals IA (états supervisor, gotchas Vite, format config généré)
- [`../../../../CLAUDE.md`](../../../../CLAUDE.md) — règles globales projet
- [`../http/CLAUDE.md`](../http/CLAUDE.md) — module HTTP (le controller backend rend l'index.html)
- [`../framework/CLAUDE.md`](../framework/CLAUDE.md) — Controller pour le rendu HTML

> **Vite tourne dans un HÔTE par famille** (`nodefony/service/viteHost.ts`, ADR-0030) : un process
> Node lancé par `fork`, qui pilote Vite par son API (`createServer`/`listen`/`close`) et rapporte
> son état par le canal `nf-held` (`nodefony/held`). `ViteProcessSupervisor` n'est plus qu'un
> adaptateur `IViteSupervisor` sur le teneur `HostHolder` du cœur. **Aucune sortie de Vite n'est lue
> pour deviner un état.**
>
> **Qui tient l'hôte** : sous `nodefony development`, le SUPERVISEUR (`HeldViteSupervisor`, plan
> `frontend` envoyé par `kernel.heldServices("frontend")`) — Vite survit aux redémarrages du
> serveur et n'est relancé que si son empreinte change (`viteFingerprint.ts`). Sans superviseur
> (`--no-watch`, `frontend:dev`), le SERVEUR (`ViteProcessSupervisor`). Les deux partagent
> `ViteFamily` : ne jamais recopier une règle de famille dans l'un des deux.

## Rôle du module

Builder frontend de Nodefony — successeur du legacy `webpackService.js` (631 L).
Pilote Vite pour transpiler les frontends déclarés par chaque module :

```ts
{ frontend: { type: "react19", entry: "./frontend/src/main.tsx" } }
```

**Approche hybride découplée** (validée par audit perf) :

- Vite tourne dans un process séparé (l'hôte `viteHost.ts`, lancé par `fork`) → zéro impact event-loop backend
- Nodefony rend l'index.html lui-même via son moteur de templates
- Le HTML inclut `<script src="/_vite/<famille>/...">` (RELATIF) → Nodefony relaie à Vite, resté sur la boucle locale ; le navigateur ne joint jamais Vite en direct
- En prod : `nodefony frontend:build` → Vite compile → `manifest.json` lu par le template helper

## Structure des fichiers

```
src/packages/@nodefony/frontend/
├── index.ts                            ← class Frontend (Module) + exports publics
├── package.json                        ← peerDeps: vite, @vitejs/plugin-react
├── rolldown.config.ts                    ← bundler — NE PAS MODIFIER
├── tsconfig.json                       ← NE PAS MODIFIER
└── nodefony/
    ├── config/config.ts                ← config default (devPort, host, autoStart)
    ├── command/
    │   ├── frontend-build.ts           ← `nodefony frontend:build`
    │   ├── frontend-dev.ts             ← `nodefony frontend:dev`
    │   └── frontend-status.ts          ← `nodefony frontend:status`
    ├── interfaces/                     ← IFrontPreset, IFrontBuilder, IViteSupervisor, IFrontendService
    ├── service/
    │   ├── FrontendService.ts          ← orchestrateur DI — @injectable
    │   ├── ViteProcessSupervisor.ts    ← adaptateur IViteSupervisor sur HostHolder (cœur)
    │   ├── viteHost.ts                 ← HÔTE forké : pilote Vite par son API (module FEUILLE)
    │   └── ViteConfigGenerator.ts      ← écrit `vite.config.generated.mjs`
    └── src/
        ├── builders/ViteBuilder.ts     ← config Vite programmatique (mode build)
        ├── presets/
        │   ├── react19-vite.ts
        │   ├── vue3-vite.ts
        │   ├── angular-vite.ts
        │   └── vanilla-vite.ts
        ├── template/TemplateHelper.ts  ← inject `<script type="module">`
        └── errors/FrontendError.ts
```

## Pipeline complet

```
Module consumer (ex: @nodefony/test-frontend-react)
  └─ initialize() → frontendService.registerEntry(this, { type, entry, ... })
                       │
Kernel onReady (env=development + autoStart=true)
  └─ FrontendService.startDev()
        ├─ ViteConfigGenerator.toMjs(entries, "development") → string
        ├─ writeFileSync(`${moduleRoot}/vite.config.generated.mjs`, str)
        └─ ViteProcessSupervisor.start()   (écrit le .mjs SEULEMENT s'il change)
              └─ HostHolder.start() → fork(viteHost) → spec par le canal nf-held
                    ├─ sonde le port (node:net), repli sur le suivant
                    ├─ createServer({ configFile, clearScreen:false, forwardConsole:false, customLogger })
                    ├─ listen(port) → report ready { port de la socket, portRetries }
                    └─ customLogger → lignes `[vite:<famille>] [WARN |ERROR ]…` → tubes → syslog

Browser GET / (HTTPS 5152)
  └─ Controller render index.html
        └─ inject frontendService.renderTags("test-frontend-react")
              → `<script src="/_vite/<famille>/@vite/client">`
              → `<script src="/_vite/<famille>/src/main.tsx">` (`/@fs/…` hors de la racine Vite)

Browser parses HTML → GET /_vite/<famille>/… (origine de la page)
  └─ reverse-proxy (@nodefony/http) → Vite 127.0.0.1:5173 → transpiled
     (socket HMR : upgrade WS relayé sur la même origine)

Kernel onTerminate
  └─ FrontendService.stopDev()
        ├─ tenu par le serveur : HostHolder.stop() : `stop` par le canal → server.close(), arbre tué au-delà de 3 s, mort attendue
        └─ porté par le superviseur : cesse d'écouter — l'hôte reste vivant pour le serveur suivant
```

## Décisions techniques figées

<!-- prettier-ignore -->
| Sujet | Décision |
| --- | --- |
| Builder | **Vite** — ESM natif, HMR rapide, cohérence rolldown backend (même moteur oxc) |
| Supervisor | Un HÔTE par famille (`viteHost.ts`, `fork`) qui pilote Vite par son API, tenu par `HostHolder` (cœur, ADR-0030 §D2 : une seule implémentation du cycle lancer/relancer/sonder/arrêter). Jamais la ligne de commande : sa sortie se devinait par expressions, et Vite 8.4 y ajoute un verrou (vitejs/vite#23624) que l'API ne pose pas. |
| L'hôte | Module FEUILLE : `node:*`, `nodefony/held` (le protocole seul, ~1 ms ; `nodefony` entier ~330 ms) et `vite`. Aucun import relatif (lancé en source `.ts` sous les tests). `nodefony/held` est déclaré `external` dans `rolldown.config.ts` — sinon le protocole serait recopié dans le `dist`. |
| Config Vite | Fichier `.mjs` GÉNÉRÉ au boot dans `${root}/vite.config.generated.mjs` |
| Plugins | Décrits en DONNÉES par chaque preset (`IFrontPreset.vitePlugins` → `IVitePluginSpec` : paquet, export, options JSON). `composePresets` (`compose.ts#composePresets`) est la source UNIQUE : le build les charge (`loadVitePlugins`), le générateur les écrit dans le `.mjs`. Plugins, `optimizeDeps` et `resolve.dedupe` ne se décident QUE dans le preset — un test importe le `.mjs` généré et compare ses plugins à ceux du build. |
| Workers | `worker.format: "es"` — UNE constante (`compose.ts#VITE_WORKER_FORMAT`) lue par le build ET le `.mjs` généré ; le défaut `iife` de Vite refuse l'`await` de premier niveau et l'`import()` dans un Worker (#1201). |
| Fichiers exécutables | `.wasm` et `.js` désignés par URL ne sont JAMAIS incorporés en `data:` (`compose.ts#assetsInlineLimit`) : sous 4 Ko, Vite le ferait au build seul, et `connect-src 'self'` les refuse. |
| Logs | `customLogger` de l'hôte → tubes (jamais l'IPC) → syslog. Niveau porté par la ligne (`parseViteHostLine`, seule lecture de `formatViteHostLog`) ; une ligne sans marque prend le niveau de son flux. |
| Cleanup | `HostHolder.stop` : `stop` par le canal, arbre tué au-delà de 3 s (`signalProcessGroup`), mort attendue (`waitAllDead`). Teneur mort → l'hôte perd son canal et sort : aucun orphelin. |
| Multi-bundles | **Une seule instance Vite multi-entry** (rolldown-style `input` map) |
| Une origine en dev (#528) | Vite écoute sur la boucle locale ; Nodefony le relaie sur l'origine de la page (`/_vite/<famille>/`, service `reverse-proxy` de `@nodefony/http`, HTTP + upgrade WS du HMR). Balises RELATIVES — aucun contenu mixte, un certificat, contexte sécurisé depuis un téléphone / un conteneur / Codespaces. `publicOrigin`, `https` et `requestHost` : RETIRÉS (clé restée = boot refusé, nommée). |
| Assets en dev | `base` Vite = **chemin réservé par famille** `/_vite/<famille>/` (`devBasePath`), monté sur le proxy inverse par `FrontendService.mountDevProxy` (résolu par nom), consulté AVANT le routage. Cible = `TemplateHelper.devTarget()` (origine LOCALE de Vite). Jamais `server.origin` (fige une origine, ignoré en mode bundlé). |
| Outils Vite | **Ni deps NI peers** — `await import()` seul ; l'app les déclare (cf § ci-dessous) |

## Mode prod (build + renderProdTags)

- **Build** : `build()` appelle `vite.build()` **par entry** (chaque bundle = son `root`/`outDir`/`base`/`manifest` → multi-module + isolation Angular). In-proc, one-shot, pas de superviseur.
  - **Idempotent** : une entrée dont `outDir/.vite/manifest.json` est plus récent que ses sources ET dont l'empreinte des versions (`.vite/nodefony-build.json`, `src/buildFingerprint.ts`) est inchangée est **ignorée** (`skipped`) → relance prod console rapide. Une montée du framework, de `vite` ou d'un paquet déclaré reconstruit. `--force` rebuild tout. Fraîcheur = VERSIONS, jamais les dates de `node_modules`.
  - **Erreurs collectées** : un bundle KO n'arrête pas les autres ; `failures[]` remonté → la commande met `process.exitCode = 1` (pipeline CI).
  - Scripts racine : `npm run build:front` (= `nodefony frontend:build`) · `npm run build:all` (backend turbo + front).
  - ✅ CLI `nodefony frontend:build` fonctionne (fix dispatch commandes de module : `CliKernel` diffère le parse des commandes non-built-in à `onPreRegister`, après enregistrement par les modules — cf `project_cli_commands_broken_claude_ts`).
- **Rendu** : `TemplateHelper.renderProdTags()` lit `outDir/.vite/manifest.json` (un manifest TROUVÉ est caché par outDir — 0 relecture disque/req ; un manifest ABSENT n'est JAMAIS caché : figer l'absence condamnait à la page blanche jusqu'au restart même après un build réussi) → `<link rel="stylesheet">` (CSS récursif) + `<link rel="modulepreload">` (imports) + `<script type="module" crossorigin>`, **préfixés par `publicPath`**. Manifest absent → commentaire HTML (pas de crash) + auto-guérison au reload suivant le build.
- **Service statique** : en prod (`env !== "development"`), `FrontendService.setupProd()` (hook `onServersReady`, async) : **une entrée SANS manifest n'est jamais servie en silence** — vite résolvable (devDeps, poste de dev) → `build()` one-shot au boot, annoncé WARNING ; vite absent (image runtime) → ERROR qui nomme l'entrée + le geste (`npm run build`). Puis monte chaque `outDir` sur son `publicPath` via `container.get("server-static").addMount(prefix, dir)` — **résolu par nom** (anti-cycle, pas d'import `@nodefony/http`). Les apps générées chaînent `nodefony frontend:build` dans leur `npm run build`. Cloud-native (nginx/haproxy/CDN frontal) = Phase 16, bascule via `publicPath` sans toucher `renderProdTags`.
- **Modules DISTRIBUÉS avec UI (studio & modules tiers)** : ce flux prod ne les concerne PAS — leur UI est pré-buildée au publish et servie par `PrebuiltUi` (@nodefony/http, molette `ui: auto|static|vite`), sans ce module. Un module en mode `static` n'appelle pas `registerEntry` → invisible de `listEntries()`/du superviseur. Cf `@nodefony/studio/CLAUDE.md` § Boot & intégration frontend.

### Coquille templatable — plus de shell hardcodé

- `renderDocument(entry, nonce?)` : lit l'`index.html` **du module** (le dev y met meta/polices/externals) + injecte les tags (marqueur `<!--nodefony:frontend-->` ou avant `</head>`, avec le `nonce` CSP) + retire le `<script>` d'entrée source. `StudioController.renderStudio` = `this.render(svc.renderDocument("studio", ctx.cspNonce))`.
- Helpers de vue (style Symfony `encore_entry_script_tags`), même source `renderTags`/`renderDocument`, injectés dans les **locals Eta** par `Controller.withFrontendLocals` (résout `frontend` par nom, anti-cycle) : `frontendTags(entry)` / `frontendDocument(entry)` / `asset(path)`. Plus de Twig/EJS (moteur de vues unique = **Eta**).

### `publicPath` — concept pivot (aligne 3 pièces)

Défaut `/_assets/<entryName>/` (surchargeable via `frontend.publicPath`). Sert de : `base` Vite au build · mount prefix de `Statics` (guard `startsWith` O(1) + strip) · préfixe des URLs émises par `renderProdTags`. → les trois restent cohérents par construction.

## Vite et les frameworks front — ce module n'en déclare AUCUN

Ni `dependencies`, ni `peerDependencies` : `vite` et les trois plugins sont chargés par
`await import()` (`FrontendService.ts` pour vite, les presets pour les plugins), et **rien
n'exige donc de les déclarer**. C'est l'application qui les porte en `devDependencies` — le
scaffold le fait, versions issues de la source unique `scaffold/versions.ts`.

**Pourquoi une simple peer OPTIONNELLE ne suffisait pas.** Une peer, même optionnelle, est
_satisfaite_ par le paquet installé en devDependency de l'application ; `npm prune --omit=dev`
considère alors qu'il appartient à l'arbre de production et **le garde**. Vite voyageait donc
dans toute image d'application à frontend — et, plus grave que le poids, la garde de
`setupProd` (« vite indisponible → ERREUR nommée, geste indiqué ») devenait **inatteignable** :
vite était toujours là pour reconstruire en silence, ce que le refus de la page blanche muette
est précisément censé empêcher. Mesuré via le smoke release, scénario `front`.

De même, **aucun framework front n'est une dépendance de ce module**. `vue` l'a été : une
application React embarquait Vue et, dans son sillage, TypeScript — 26,6 Mo. Le module ne
l'importe nulle part ; `"vue"` n'y apparaît que comme CHAÎNE dans les configs Vite générées
(`optimizeDeps`, `resolve.dedupe`).

Les entrées `external` du `rolldown.config.ts` restent, elles, légitimes et nécessaires : elles
disent au bundler de ne pas inliner ces imports dynamiques. Un `external` sans peer n'est PAS une
dérive ici — l'audit `nodefony-check-externals` doit lire ce paragraphe avant de conclure.

## Gotchas

- **`vite.config.generated.mjs` overwrite** : régénéré à CHAQUE `startDev()`. Ne JAMAIS éditer manuellement.
- **Port Vite réel ≠ port configuré** : `strictPort: true` est imposé par l'hôte, Vite ne se décale donc jamais seul. L'hôte SONDE le port (`probePort`, `node:net` : `EADDRINUSE`, et `EACCES` sous Windows) AVANT `createServer`, et prend le suivant du bloc (`portRetryAttempts`). Pourquoi sonder nous-mêmes : avec `strictPort`, Vite rejette par `Error("Port N is already in use")` — un texte sans code. Port pris entre sonde et écoute → nouvelle sonde, `listen(port+1)` sur le MÊME serveur. Le port rapporté est celui de la SOCKET (`httpServer.address()`).
- **`vite.config.generated.mjs` n'est réécrit que s'il CHANGE** : Vite surveille son fichier de config et redémarre à toute écriture, même identique — réécrire à chaque démarrage relancerait le Vite qu'on garde chaud (#692).
- **Titre `nodefony-vite[…]`** : posé par l'hôte (`process.title`, `fork` n'a pas d'`argv0`), composé côté adaptateur sur `DEV_VITE_PREFIX` (cœur) — `nodefony status`/`stop` le reconnaissent en tête de ligne `ps`.
- **L'hôte ignore `SIGINT`**, et il s'identifie `nodefony-held[<clé>]` avant d'affiner son titre : c'est `serveHeldService` (cœur) qui le fait pour TOUT hôte. Entrée par `serveHeldServiceIfMain(import.meta, …)` — jamais `argv[1]` comparé à l'URL du module, qui échoue par un lien symbolique.
- **`@vitejs/plugin-react` paresseux** : chargé via `await import()` dans le preset → pas d'erreur si pas installé tant qu'aucun module ne déclare `type: "react19"`.
- **PathRoot vs entryFile** : `entryFile` est relatif au root du module (ex: `./frontend/src/main.tsx`), `root` est la racine front (ex: `./frontend`). L'URL de l'entrée suit la règle de Vite (`TemplateHelper.ts#devEntryUrl`) : relative (`/src/main.tsx`) sous la racine Vite — celle de la PREMIÈRE entrée de la famille (`ViteConfigGenerator.ts#viteDevRoot`) —, `/@fs/<absolu>` hors d'elle. Une entrée posée en `/@fs` sous la racine existait sous deux URL, donc en deux instances.
- **`experimentalDecorators` requis** : Service injectable via `@injectable()` — sans lui les décorateurs ne compilent pas. `emitDecoratorMetadata` reste à `false` : une dépendance se nomme par `@Inject("nom")` (ADR-0018).
- **Pas de `@nodefony/framework` en dep dure** : framework dépend de http qui peut dépendre de frontend → on garde frontend en bout de chaîne, sans import framework.

## Ce qu'il ne faut JAMAIS faire sans accord

- Modifier `rolldown.config.ts` ou `tsconfig.json`
- Redéclarer `vite` ou ses plugins en `dependencies` **ou en `peerDependencies`** (cf § ci-dessous — une peer suffit à les faire voyager en production)
- Ajouter un framework front (`vue`, `react`…) aux `dependencies` : ce module est un BUILDER, il n'en importe aucun
- Importer `@nodefony/framework` ou `@nodefony/http` (cycles potentiels via app config)
- Faire tourner Vite dans le process serveur ou dans un `worker_threads` (testé/rejeté — sérialisation logs explose ; un greffon qui plante emporterait le serveur)
- Lire la sortie de Vite pour en déduire un état (« prêt », « port pris ») : l'hôte le RAPPORTE par le canal

## Surface réelle

- **Presets** (`nodefony/src/presets/`) : `react19-vite`, `vue3-vite`, `angular-vite`,
  `vanilla-vite`, `svelte5-vite` (spécificateur d'import par VARIABLE : le plugin
  `@sveltejs/vite-plugin-svelte` n'est pas installé dans CE dépôt — l'app le porte).
  Solid n'existe pas.
- **Commandes** (`nodefony/command/`) : `frontend:build`, `frontend:dev`, `frontend:status`.
  Il n'y a **pas** de `frontend:create` — poser une interface passe par le scaffold du cœur :
  `nodefony create front [nom] --frontend <moteur>` sur une application ou un module déjà
  générés, ou `nodefony create module <nom> --frontend <fw>` pour un module neuf. C'est cette
  commande que le service NOMME au démarrage quand aucune entrée n'est déclarée (`FrontendService`,
  branche `entries.length === 0`) : la liste des moteurs y est relue depuis `FRONTEND_CHOICES`
  (cœur, `cli/scaffold/spec.ts`), jamais recopiée.
- **Multi-bundle** : exercé en vrai — Studio et `@nodefony/test-frontend-react` coexistent.
- `TemplateHelper` injecte le `manifest.json` en production (tags hashés).

> Avancement → les **tickets**, ou hors ligne l'empreinte générée `.ai/BOARD.md`. Le HMR cross-module reste ouvert ; il ne
> passera **pas** par `watcherService` (service retiré du Kernel — le dev est piloté par
> `DevSupervisor`).
