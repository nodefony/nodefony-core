---
adr: 7
title: NodefonyKernel isomorphe — geler le contrat runtime client du framework (design only)
lang: fr
navTitle: NodefonyKernel isomorphe
date: 2026-07-03
status: accepted
deciders: [Christophe CAMENSULI]
tags:
  [
    client,
    isomorphisme,
    kernel,
    realtime,
    observabilite,
    securite,
    dx,
    release-10,
  ]
---

# ADR-0007 — NodefonyKernel isomorphe : geler le contrat runtime client (design only, implémentation Phase 3.2)

## Statut

Accepté (2026-07-03). **Design only** : cet ADR gèle le **contrat** (nom, périmètre, surface API,
budgets, invariants) qui sera publié avec `nodefony@10.0.0`. **L'implémentation est différée en
Phase 3.2 post-MVP**. Comme l'ADR-0006, ce document EST la spécification à respecter le jour de
l'implémentation.

**Révision du 2026-12-19 (seconde) — le noyau prévient ses services (#917).** D5 ne s'arrêtait
qu'aux événements : un service composé n'était jamais prévenu, et `terminate()` l'oubliait sans
lui parler — un minuteur ouvert par lui vivait jusqu'à la fin de la page. Le noyau appelle
désormais trois points d'entrée FACULTATIFS, décrits par le contrat structurel
`INodefonyKernelService` (aucun héritage) : `onBoot(kernel)` après l'événement `onBoot`, dans
l'ordre d'enregistrement, chacun ATTENDU avant la socket et `onReady` (qui veut donc dire
« services prêts ») ; `onTerminate(kernel)` puis `clean()` après l'événement `onTerminate`, en
ordre INVERSE, sans attente (`pagehide` n'accorde aucun délai). Vocabulaire du noyau serveur et de
`Service.clean()`, symétrie nominale de D5. Règles de bord : un échec est journalisé en `ERROR`
en nommant le service, sans arrêter les autres ; un service non démarré ne reçoit pas
`onTerminate` mais reçoit `clean()` ; un service enregistré tard démarre aussitôt ; une instance
remplacée est arrêtée. La socket `realtime` reste HORS du cycle : partagée par URL avec la barre
de debug, elle garde le cycle que le noyau lui donnait déjà (`connect`/`disconnect`). Le registre
passe d'un objet sans prototype à une `Map` : seul l'ordre d'insertion de la `Map` vaut pour toute
clé. **Alternatives écartées** : laisser chaque service s'abonner à `onTerminate` (le contournement
d'avant, qui obligeait chaque service à connaître le noyau et n'ordonnait rien) ; ne rien attendre
au démarrage (`onReady` n'aurait plus rien garanti).

**Révision du 2026-12-19 — le bus du noyau s'ouvre à l'application, ses noms restent au noyau (#916).**
D2 gagne `fire()`, et D5 devient une carte typée : `NodefonyKernelEvents` (nom → arguments,
`onVisibility` reçoit un `boolean`) reste FERMÉE et réservée au noyau ; `NodefonyAppEvents`, vide,
s'augmente comme `NodefonyKernelServices`. `on`/`off` acceptent les deux, `fire` seulement les
événements d'application : un nom du noyau est refusé au compilateur et lève une `TypeError` à
l'exécution. Motif : rien n'écoute le bus pour agir sur la socket (`setIdentity` la re-négocie
directement), mais les liaisons de vue, la barre de debug et la console d'administration libèrent
leurs ressources et purgent leurs caches sur la parole du noyau — un faux `onTerminate` les
tromperait. **Alternative écartée** : un second bus réservé à l'application, qui doublait le
mécanisme d'écoute sans protéger mieux. `Event` rejoint le barrel `nodefony/client` ; aucun octet
de plus au bundle, `Service` le tirait déjà.

**Révision du 2026-10-09 — le noyau prend son nom de famille, et entre dans les composants.**
Le noyau s'appelle désormais **`NodefonyKernel`** (`src/nodefony/src/client/NodefonyKernel.ts`), comme
`NodefonySocket` et `NodefonySse` : la référence du framework porte son nom, pas un préfixe
`Client` qu'aucune autre brique n'emploie. Toute la famille suit — `INodefonyKernel`,
`NodefonyKernelOptions`, `NodefonyKernelState`, `NodefonyKernelEvent`, `NodefonyKernelIdentity`,
`NodefonyKernelServices` (registre augmentable) — et la fabrique `createClientKernel` disparaît :
elle ne faisait que `return new`, et une seule façon de construire vaut mieux que deux. Pas de
période de dépréciation : rien de tout cela n'a encore été publié. Les révisions datées ci-dessous
gardent les noms de leur époque.
Dans le même geste (#576), **D2 gagne `off()`** — sans lui, une liaison de vue ne pouvait pas
suivre le noyau sans fuir un écouteur par montage — et `on`/`off` deviennent inertes sur un noyau
terminé. Les quatre fournisseurs acceptent une troisième source, `kernel`, qui l'emporte sur
`client` et `url` (règle écrite une fois, dans `connectShared`), et chaque front lit le noyau, son
état et son identité déclarée (`useNodefonyKernel*`, `injectNodefonyKernel*`, `nodefonyKernel*`).
**D7 est inchangé** : les vitrines restent nues, et leur verrou cherche désormais `NodefonyKernel`.

**Révision du 2026-09-01 — l'opt-in strict porte sur la COMPOSITION, pas sur le DIAGNOSTIC.**
D7 est précisé (voir sa section) : les quatre vitrines restent nues, décision confirmée, et ce qui
valait la peine d'exister sans noyau en est SORTI. L'annonce dans la console et le handle `nodefony`
vivent désormais dans `src/nodefony/src/client/announce.ts`, que le noyau ET une socket nue
appellent. Motif : une page qui emploie Nodefony sans noyau ne disait rien d'elle-même, et un
développeur qui tape `nodefony` dans sa console et obtient `undefined` en conclut que le framework
n'est pas chargé — alors que sa socket tourne. Le mode d'exécution du SERVEUR voyage en prime dans
`realtime:welcome` (`env`, **posé uniquement hors production**) : `import.meta.env.DEV` ne dit que le
mode du bundle, et une application bâtie pour la production mais servie par un serveur de
développement restait muette. Aucun mode explicite n'a été ajouté au noyau client : deux déductions
suffisent, et `banner` reste la seule molette.

**Révision du 2026-08-31 (seconde) — la console d'administration est portée, le contrat est PUBLIÉ.**
D11.4 est fait : `RootStore` compose par `createClientKernel`, son fournisseur React est nourri par
`kernel.get("realtime")` **sans conversion de type forcée**, et le cycle d'identité est délégué —
les deux gardes de D9 ont quitté le magasin pour le framework. `IClientKernel` est revenu au barrel
client, et `clientSurfaceExercised` reste vert : quelqu'un le tient enfin. Le portage a révélé un
**quatrième** défaut que l'implémentation seule n'avait pas vu — la composition avait lieu au
`boot()` alors qu'une application câble ses magasins AVANT de démarrer ; elle a lieu au constructeur,
et `boot()` ne fait plus que connecter. Il a aussi ajouté `connectOnBoot`, parce qu'une socket
authentifiée s'ouvre au login et non au démarrage. Constaté à l'écran (navigateur piloté) : socket
ouverte 1,1 s après le login, `realtime:welcome` reçu, 12 requêtes du pont pour 12 réponses, zéro
erreur de console et zéro réponse HTTP ≥ 400.

**Révision du 2026-08-31 — l'implémentation a démenti trois points du contrat.**
`ClientKernel` existe (`src/nodefony/src/client/ClientKernel.ts`, aujourd'hui `NodefonyKernel.ts`), et l'exercice par le compilateur
a fait tomber ce qu'aucune relecture n'avait vu — c'est très exactement ce que la révision
précédente annonçait. Trois corrections, détaillées sous D2 : le registre typé sur la **classe**
`NodefonySocket` ; une porte d'entrée pour l'identité (`setIdentity`), sans quoi **D9 restait
inapplicable** ; et le membre `log` renommé `syslog`, parce qu'il masquait la méthode d'écriture de
`Service`. Le kernel **compose** un `Service` au lieu d'en hériter (raison sous D3). D10 est câblé,
avec un outil différent de celui écrit ici (voir D10).

**Révision du 2026-08-27 — D2 et le 1ᵉʳ consommateur.** Le contrat n'est finalement **pas publié**
avec la 10.0.0 : rien ne l'exerçait, et il portait deux défauts qu'une implémentation aurait
révélés (détail sous D2). Il rejoindra la surface publiée quand une **application réelle** l'aura
éprouvé — **Studio**, et non le debug-client. Le reste de l'ADR est inchangé.

## Contexte (vérifié dans le code le 2026-07-03)

### 1. L'isomorphisme est l'ADN de Nodefony — et il est déjà à moitié construit

Le package `nodefony` a **deux visages compilés depuis la même source** :

- condition `browser` sur l'export racine + subpaths client dédiés `./client`, `./react`,
  `./roles`, `./debugbar`, `./debugbar.js` (standalone) — `src/nodefony/package.json` ;
- un build client séparé (`createClientConfig`, 4 entries + standalone) — à l'époque dans
  `rollup.config.ts`, aujourd'hui `rolldown.config.ts` (Rollup a été retiré depuis) ;
- une **garantie compilateur** « zéro node-ism » : `tsconfigClient.json` → `"types": []`,
  `lib DOM`, et 3 shims d'alias (`node:util`, `node:events`, `cli-color` →
  `src/client/shim/*`) ;
- des primitives **déjà isomorphes** : `Container`, `Service`, `Syslog`/`Pdu`, `Tools`
  (zéro import `node:` direct — vérifié), `Event` (via shim `EventEmitter`), `NodefonySocket`,
  `JsonRpcPeer`, `AdaptiveRate`, `Storage`, la debug bar ;
- le pattern « 1 source, N consommateurs » **fonctionne déjà** : le modèle pur du profiler
  (`NetworkModel`, `computeWaterfall` — `src/client/debugbar/index.ts`) est consommé à la fois
  par la debug bar et par la page Profiler de Studio, sans duplication.

### 2. Le déséquilibre : un Kernel côté serveur, rien côté client

Côté serveur, le `Kernel` orchestre tout : lifecycle en 11 hooks ordonnés (`onInit` →
`onPreStart` → `onStart` → `onPreRegister` → `onRegister` → `onPreBoot` → `onBoot` → `onReady` →
`onServersReady` → `onPostReady` → `onTerminate`, bitmask documenté
`src/nodefony/src/kernel/MEMORY.md:40`), DI, config, logs, modules. Tout composant s'y accroche —
c'est ce qui rend le back cohérent.

Côté navigateur, **aucun équivalent**. Chaque app front doit recâbler à la main la composition,
le lifecycle et l'observabilité. La preuve vivante est Studio :

- `frontend/src/stores/` = **1 511 lignes** de glue MobX, dont `RootStore.ts` (173 l) =
  composition root manuelle (instancie `NodefonySocket.shared`, `ApiClient`, `AuthService`,
  8 stores, câble les erreurs API → notifications, l'URL WS dérivée de l'origine, etc.) ;
- `ConnectionStore.ts` (326 l) = gestion connexion/reconnexion/abonnements/stats ;
- `AuthStore.ts` (265 l) = identité.

### 3. Le drift front est déjà mesurable — et il a déjà produit un trou de sécurité

Trois faits, vérifiés :

1. **`ApiClient` et `AuthService` vivent dans Studio**
   (`studio/frontend/src/services/ApiClient.ts`), pas dans le core. La prochaine app front (ou le
   debug-client) devra les réécrire — le wrapper `fetch` (cookies BFF `same-origin`, gestion 401
   non-destructive, pont socket (`api.request`)) n'est **pas réutilisable** aujourd'hui.
2. **Une règle de SÉCURITÉ vit dans la glue d'une seule app** : `RootStore.ts#RootStore.constructor` — au
   changement d'identité, la socket WebSocket doit être re-handshakée (`disconnect()` +
   `connect()`), sinon le pont `api.request` rejoue des requêtes avec le token de l'**ancienne**
   identité gravée au handshake → fuite de données (**vécu en prod**). Toute app qui recâble sa
   glue sans reproduire cette reaction MobX **reproduit la faille**. Une règle de sécurité ne doit
   pas dépendre de la qualité du câblage artisanal de chaque app.
3. **La façade client viole les règles du core** : `src/client/index.ts` = `class Nodefony`
   singleton + **`export default`** (règle « named exports only » violée), et cette façade est
   **incohérente** avec le node (`Nodefony` statique, `getKernel()`). Audit client de mai
   (points B/C), jamais soldé. Fait nouveau vérifié ce jour : **aucun consommateur n'importe ce
   default** (Studio importe `{ NodefonySocket }` en named) → le retirer coûte ~0 aujourd'hui,
   une major demain.

### 4. La release 10 rend le contrat public — c'est maintenant ou dans une major

Le modèle de release tranché (§6bis `docs/release/nodefony-10.md`, modèle B N-packages lockstep)
publie les subpaths client **dans** `nodefony@10.0.0`. Tout ce qui sort par `nodefony/client` et
`nodefony/react` devient une promesse SemVer. Geler le contrat avant de publier coûte un
document ; après, une major.

## Décision

> Nommage : **`NodefonyKernel`** (classe), **`INodefonyKernel`** (contrat), conventions `I*` du repo —
> la famille `Nodefony*` de `NodefonySocket` et `NodefonySse`. Construit par `new`, sans fabrique.
> Le terme « kernel » est assumé : c'est le **même modèle mental** que le back — un chef
> d'orchestre de la couche technique — appliqué au navigateur. L'isomorphisme de Nodefony n'est
> pas « le même code partout », c'est **« le même modèle mental partout, le même code quand c'est
> pertinent »**.

### D1 — Périmètre fermé : le NodefonyKernel possède l'INFRA, jamais la VUE

**Il possède** (liste fermée) :

1. **La composition** des services techniques : registre de services nommés typés (log, api,
   realtime, storage, notifications).
2. **Le lifecycle client** mappé sur le navigateur (D5).
3. **L'observabilité** : `Syslog`/`Pdu` client de série, corrélation front→back (D8).
4. **Le cycle d'identité runtime** : réaction au changement d'identité → re-handshake socket +
   purge des caches enregistrés (D9).
5. **Le pont d'événements navigateur** : `visibilitychange`, `online`/`offline`,
   `beforeunload`/`pagehide`, exposés comme événements kernel.

**Il ne possédera JAMAIS** (clause anti-dérive) : le rendu, le routing, l'état métier, les
composants UI. React (ou Vue/Angular) + React Router + MobX restent maîtres de la vue. Les stores
deviennent des **adaptateurs minces** au-dessus des services du kernel. Un framework front qui
possède le rendu se bat contre React — ligne rouge. Sont exclus aussi, par définition : routeur
HTTP, firewall, ORM, serveurs — ces concepts n'existent pas dans un navigateur.

### D2 — Contrat d'abord : `INodefonyKernel` publié types-only en 10.0.0, implémentation différée

> **Révisé le 2026-08-27 — le contrat N'est PAS publié en 10.0.0.** La décision ci-dessous tient
> par son intention (spécifier avant d'implémenter) mais pas par son geste : elle a mis sur npm un
> contrat que **rien n'exerçait**. Le précédent qu'elle invoque — `IRealtimeSocket`, publié avant
> que le hub serveur ne soit complet — ne s'applique pas : celui-là avait `NodefonySocket` pour
> l'implémenter, donc le compilateur l'a vérifié dès le premier jour. `INodefonyKernel` n'a jamais eu
> ce garde-fou, et il portait déjà deux défauts qu'une implémentation aurait fait tomber : son
> registre (`realtime?: IRealtimeSocket`) ne pouvait pas nourrir `NodefonyProvider`, qui exige la
> classe `NodefonySocket` ; et `IRealtimeSocket` n'ayant ni `connect`, ni `disconnect`, ni `state`,
> ni `identity`, le contrat ne savait pas exprimer le re-handshake d'identité de **D9**.
>
> Les coûts sont asymétriques : publier maintenant un contrat faux, c'est une **majeure** pour le
> corriger ; l'ajouter une fois exercé, c'est une **mineure**. Le réexport est donc sorti du barrel
> client. La spécification reste ce document, et le contrat reste dans le dépôt.
>
> Il revient dans la surface publiée le jour où une **application réelle l'exerce** — Studio, pas le
> debug-client : seule une application complète (identité, socket, stores) éprouve la structure.
> Gardé par `src/nodefony/src/tests/clientSurfaceExercised.test.ts`, qui refuse toute interface
> publiée par le barrel client que rien n'exerce dans le dépôt.
>
> **Révision du 2026-08-31 — ce que l'implémentation a corrigé.** Écrire `NodefonyKernel` a fait
> tomber trois points, dont deux étaient déjà soupçonnés et un ne l'était pas :
>
> 1. **Le registre est typé sur la classe `NodefonySocket`**, non sur `IRealtimeSocket`. Le seul
>    consommateur publié du registre est `NodefonyProvider`, dont la prop `client` exige la classe ;
>    et l'interface n'ayant ni `connect`, ni `disconnect`, ni `state`, ni `identity`, le contrat ne
>    savait pas exprimer le re-handshake de D9. Un registre nomme des services **composés**, pas des
>    abstractions : l'affaiblir n'achetait rien et imposait une conversion de type forcée.
> 2. **`setIdentity(identity)` entre dans la surface v1.** Le contrat décrivait `onIdentityChange`
>    sans jamais dire **comment le kernel apprend** qu'un login a eu lieu : c'est l'application qui
>    le sait. Sans cette porte, D9 — une règle de sécurité — restait une intention non exécutable.
>    L'identité porte une `key` de compte : la garde compare des clés, jamais des objets, sinon un
>    profil rafraîchi couperait la socket.
> 3. **`readonly log: Syslog` devient `readonly syslog: Syslog`.** Celui-là n'était pas soupçonné :
>    tout `Service` Nodefony porte déjà `log(...)` comme **méthode d'écriture**, et une propriété du
>    même nom l'aurait masquée. `syslog` est le nom que le framework donne partout ailleurs au même
>    objet — l'isomorphisme, c'est le même modèle mental des deux côtés du fil.
>
> Le contrat reste **hors du barrel** : la classe, sa fabrique et les types d'usage sont publiés,
> `INodefonyKernel` non. Le gate `clientSurfaceExercised` serait déjà vert — une classe l'implémente
> vraiment — mais l'ordre de D11 tient : ce qui éprouve une architecture est une **application**,
> et un kernel testé contre lui-même se donne toujours raison. Le retour du contrat est le livrable
> de #91, pas une formalité à avancer.

La 10.0.0 publie **l'interface** (`src/client/INodefonyKernel.ts`, exportée `export type` depuis le
barrel client) : **0 octet de runtime, 0 risque, et le nom + la surface sont gelés SemVer**.
C'est le pattern déjà éprouvé par le realtime : le contrat `IRealtimeSocket`/`IRealtimeChannel` a
été publié et stabilisé avant que le hub serveur ne soit complet — les consommateurs ont codé
contre le contrat, l'implémentation a suivi par incréments verts.

Surface gelée (v1 du contrat — volontairement minimale) :

```typescript
export interface INodefonyKernel {
  // ── Composition (registre de services nommés, typé par augmentation) ──
  get<K extends keyof NodefonyKernelServices>(
    name: K,
  ): NodefonyKernelServices[K];
  set<K extends keyof NodefonyKernelServices>(
    name: K,
    svc: NodefonyKernelServices[K],
  ): void;
  has(name: string): boolean;

  // ── Lifecycle (D5) ──
  boot(): Promise<void>; // compose + connecte (idempotent)
  terminate(): Promise<void>; // flush + arrêt des services (inverse) + disconnect (best-effort sur pagehide)
  readonly state: "created" | "booting" | "ready" | "terminated";

  // ── Événements (mêmes noms nominaux que le back quand le sens est le même) ──
  on(event: NodefonyKernelEvent, handler: (...args: unknown[]) => void): this;
  // "onBoot" | "onReady" | "onTerminate" | "onIdentityChange" | "onVisibility" | "onOnline"
  off(event: NodefonyKernelEvent, handler: (...args: unknown[]) => void): this; // révision #576 — inerte une fois terminé

  // ── Observabilité (D8) ──
  readonly log: Syslog; // logger client de série (Pdu isomorphes)
}

/** Registre typé par augmentation de module — même mécanique que NodefonyModuleConfig back. */
export interface NodefonyKernelServices {
  realtime?: IRealtimeSocket;
  // "api", "storage", "notifications"… : ajoutés par augmentation, pas par le contrat v1.
}
```

**Pourquoi minimal** : chaque méthode publiée est une promesse de major. Le registre typé par
**augmentation de module** (`declare module "nodefony"`) réutilise la mécanique validée par
`NodefonyModuleConfig` (ADR-0006) : extensible sans jamais casser le contrat.

### D3 — Composition explicite, PAS de DI à décorateurs côté client

> **Révision du 2026-08-31 — le kernel COMPOSE un `Service`, il n'en hérite pas.** L'héritage
> paraissait évident (symétrie avec le back, où le Kernel est un Service) et le compilateur l'a
> refusé : `Service.get`/`set` sont la façade du container d'injection, `get<T>(name: string): T | null`
> — « n'importe quel objet sous n'importe quel nom » —, quand le registre du kernel est **typé et
> fermé** par le contrat. Hériter revenait à resserrer une méthode publique de la classe de base
> (TS2416). Le refus disait une vérité de conception, pas une contrariété de typage : **deux
> mécanismes différents portaient le même nom.** La composition garde les briques isomorphes du
> cœur — bus d'événements, `Syslog` — sans exposer une surface qui n'est pas celle du contrat.

Le kernel client est une **composition root explicite** (comme `RootStore` aujourd'hui, mais
contractuelle), **pas** un container à décorateurs :

- les décorateurs `@injectable`/`@inject` + `reflect-metadata` restent **back-only** — ils sont
  déjà exclus du build client (`tsconfigClient.json` exclut `src/kernel/**`), et n'ont rien à y
  faire : le poids (`reflect-metadata` ≈ 3 KB gzip + metadata emit sur chaque classe) n'achète
  rien qu'une factory explicite ne donne pas dans une app front ;
- cette décision **entérine** le choix déjà posé par Studio (`RootStore.ts#realtimeUrl` : « Pas de DI lib
  côté front : MobX + un objet RootStore suffit, durable, facile à mocker en test ») — le
  NodefonyKernel formalise ce qui marche, il n'impose pas ce qui manque ;
- le `Container` isomorphe existant (déjà exporté par le barrel client) reste disponible pour qui
  en veut, mais le contrat `INodefonyKernel` n'expose que le registre `get`/`set` typé.

### D4 — Façade unique : mort de l'export default et du singleton `class Nodefony` client

La 10.0.0 supprime du barrel client (`src/client/index.ts`) la `class Nodefony` singleton
et son `export default`. Une seule forme d'accès : **named exports** + factory
**`new NodefonyKernel(options)`**.

- **Pourquoi une factory et pas un singleton** : testabilité (N kernels en test), pas d'état de
  module global (piège HMR Vite vécu : un contexte dédoublé par réévaluation de module —
  gotcha StoreContext Studio), et symétrie avec le back où le singleton `kernel` exporté a déjà
  été supprimé pendant la migration TS (`import { kernel }` → `Nodefony.getKernel()`).
- **Pourquoi maintenant** : coût mesuré aujourd'hui = **zéro consommateur** de ce default
  (vérifié repo entier) ; après publication = une major.
- La façade utilitaire (`generateId`…) devient des named exports plats — ce qu'elle aurait
  toujours dû être.

### D5 — Lifecycle client : symétrie nominale avec le back, sémantique navigateur

Mapping gelé (noms alignés sur les hooks kernel back **quand le sens est le même**, jamais de
hook back singé sans équivalent réel) :

| Événement kernel client | Déclencheur navigateur                         | Équivalent back     |
| ----------------------- | ---------------------------------------------- | ------------------- |
| `onBoot`                | `boot()` appelé (composition faite)            | `onBoot`            |
| `onReady`               | services connectés (socket ouverte ou opt-out) | `onReady`           |
| `onIdentityChange`      | identité runtime change (login/logout/switch)  | — (client-specific) |
| `onVisibility`          | `document.visibilitychange`                    | — (client-specific) |
| `onOnline`              | `online`/`offline`                             | — (client-specific) |
| `onTerminate`           | `pagehide`/`beforeunload` (best-effort)        | `onTerminate`       |

Ces six noms sont **réservés au noyau** (révision #916) : l'application les écoute, elle publie les
siens par `fire` après les avoir déclarés dans `NodefonyAppEvents`.

Les SERVICES composés suivent le même cycle (révision #917) : `onBoot` attendu dans l'ordre
d'enregistrement entre l'événement `onBoot` et `onReady`, puis `onTerminate` et `clean()` en
ordre inverse après l'événement `onTerminate` — contrat `INodefonyKernelService`.

**Pourquoi `pagehide` et pas seulement `beforeunload`** : `beforeunload` n'est pas fiable sur
mobile (bfcache) ; `pagehide` est le signal moderne recommandé. Le contrat nomme l'événement
kernel (`onTerminate`), l'implémentation choisira les listeners exacts — le contrat ne fige pas
un détail navigateur susceptible d'évoluer.

### D6 — Habitat : le subpath `nodefony/client` existant — pas de nouveau subpath

`INodefonyKernel` (types) et, en Phase 3.2, `new NodefonyKernel` (runtime) vivent dans le barrel
`nodefony/client`. Pas de `nodefony/kernel-client`. **Pourquoi** : le kernel est le cœur du
client, pas une option périphérique ; les subpaths séparés (`react`, `debugbar`, `roles`,
futurs `sip`/`media`) restent réservés à ce qui doit être tree-shaké à 0 octet. Les deux règles
de fer existantes sont **reconduites telles quelles** : ① jamais de réexport sip/media/debugbar
depuis `client/index.ts` ; ② le barrel node (`src/index.ts`) ne tire jamais `src/client`.

### D7 — Opt-in strict : le kernel compose, il n'impose pas

Chaque primitive reste utilisable **nue**, sans kernel : `NodefonySocket.shared()` (utilisé par
Studio et la debug bar aujourd'hui — `NodefonySocket.ts#NodefonySocket.shared`) continue de fonctionner tel quel,
de même que `mountDebugBar()`, les hooks `nodefony/react`, `Storage`. Le NodefonyKernel est la
**voie recommandée** pour une app complète, jamais un péage. **Pourquoi** : la DX des cas simples
(un widget, une page, un POC) est un actif — un kernel obligatoire pour afficher 3 stats serait
un échec produit, et c'est la même philosophie que le hub realtime (« le hub c'est le patron »
n'a jamais signifié « le hub est obligatoire pour ouvrir une socket »).

**Précision du 2026-09-01 — l'opt-in porte sur la COMPOSITION, jamais sur le diagnostic.** La
question posée par #136 était : nos quatre vitrines n'utilisent pas le noyau, faut-il qu'une
l'adopte ? **Non.** La console d'administration l'exerce déjà de bout en bout (identité, bascule de
compte, services composés) ; une vitrine qui l'adopterait exercerait un noyau _vide_ et contredirait
la démonstration qu'elle porte — « deux concepts pour afficher un message temps réel ». Le trou
n'était pas « le noyau sert trop peu », c'était **qu'une page sans noyau ne dit rien d'elle-même**.

Ce qui vaut sans noyau en est donc sorti, dans `src/nodefony/src/client/announce.ts` :

- le **badge** d'une ligne — au plus un par page ; quand un noyau existe, il s'annonce dans son
  constructeur, avant de composer sa socket, et c'est donc SON nom qui s'affiche ;
- le **handle** `nodefony` — `kernel` quand il y en a un, sinon `socket`, `sockets()`, `identity()` ;
- le **groupe replié et son tableau**, une seule implémentation pour les deux chemins : le noyau
  passe ses lignes (état, identité, services), une socket nue passe les siennes (adresse, état,
  identité, canaux, actions) au premier `realtime:welcome` — avant l'accueil il n'y aurait rien à
  montrer, et une socket s'efface toujours devant un noyau.

Le handle **ne retient rien** : il lit le registre que `NodefonySocket.shared()` tient déjà. Une
socket construite hors du partage fait sortir le badge sans figurer dans `sockets()` — la retenir en
ferait une fuite pour un confort.

Deux gardes, mêmes dans les deux sens : `banner: false` fait taire l'annonce ET le handle, côté
noyau comme côté socket ; et le handle n'est jamais posé en production. Le mode d'exécution se
déduit de deux sources — `import.meta.env.DEV` (le bundle) et `env` du `realtime:welcome` (le
serveur, **absent en production** : une permission de parler ne s'accorde pas par défaut).

Ce que le dépôt en garde : `announceWithoutKernel.test.ts` verrouille les deux moitiés, y compris le
fait qu'**aucune vitrine ne compose de noyau** — la dérive à craindre est l'inverse de celle qu'on
soupçonnait, qu'on « améliore » une vitrine et qu'on perde le chemin court sans que rien ne le dise.

### D8 — L'observabilité full-stack est LE différenciateur embarqué

Deux briques, dans cet ordre :

1. **`ApiClient` remonte dans le core client** (généralisation de
   `studio/frontend/src/services/ApiClient.ts`) : wrapper `fetch` avec cookies BFF
   `same-origin`, gestion 401 **non-destructive** (ne jamais détruire une session
   potentiellement valide sur un 401 transitoire — leçon Studio), pont socket (`api.request`) via la
   socket (optionnel), et **corrélation native** : chaque requête émet
   `traceparent`/`x-request-id`, corrélés au `Pdu.requestId` back.
2. **Le bus de debug isomorphe** (canal `syslog:front`) : les `Pdu` émis par le `Syslog` client
   remontent par la socket, réinjectés dans le Syslog back → **une seule trace
   clic → route → ORM → render**, corrélée par `requestId`. C'est la 1ʳᵉ brique consommatrice du
   kernel (Phase 3.2, avec le debug-client), et l'aboutissement front de la vision Log Backplane.

**Pourquoi c'est le différenciateur** : aucun framework front/back JS n'offre la trace
full-stack corrélée out-of-the-box — c'est exactement le genre de propriété qui n'émerge que
d'un framework où client et serveur partagent le même modèle (`Pdu` isomorphe + socket native).
Et c'est la matière première de la couche IA (Phase 12) : un flux d'événements unifié et corrélé.

### D9 — La sécurité d'identité devient structurelle (sort de la glue applicative)

Le cycle « identité change → re-handshake socket + purge des états scopés utilisateur »
(aujourd'hui `RootStore.ts#RootStore.constructor`, règle née d'une **fuite vécue en prod**) devient un
comportement **du kernel** (`onIdentityChange`) :

- le kernel re-négocie la socket (`disconnect()`/`connect()` — relecture du cookie courant, les
  abonnements se rejouent par ref-counting déjà dans `NodefonySocket`) ;
- il notifie `onIdentityChange` pour que l'app purge ses propres caches ;
- il applique les gardes déjà apprises : jamais de `disconnect()` au boot (couperait les
  requêtes en vol via le pont), purge uniquement sur un **vrai** changement de compte.

**Pourquoi** : une propriété de sécurité (anti-élévation de privilège sur socket à identité
figée) doit valoir **par construction** pour toute app Nodefony, pas par la vigilance du dev qui
recopie la glue. C'est le même principe que le firewall back : la sécurité est dans le
framework, pas dans chaque controller.

### D10 — Budgets bundle chiffrés + gate outillée

Mesures du jour (gzip, dist réel, 21 fichiers `preserveModules`) : total entries client
≈ 50 KB, dont debug bar ≈ 26,4 KB, react+roles ≈ 6 KB → **cœur `nodefony/client` ≈ 17,6 KB**.
Budgets gelés :

| Entry                           | Aujourd'hui        | Budget 10.x (gzip) |
| ------------------------------- | ------------------ | ------------------ |
| `nodefony/client` (barrel)      | ~17,6 KB           | **≤ 30 KB**        |
| dont NodefonyKernel (Phase 3.2) | 0 (types)          | **≤ +6 KB**        |
| `nodefony/react`                | ~6 KB (avec roles) | ≤ 10 KB            |
| `nodefony/debugbar`             | ~26,4 KB           | ≤ 35 KB (dev-only) |

Gate : **un contrôle par entry câblé dans le pipeline release**, avant le pack — après, le
tarball existe et la tentation de « voir plus tard » gagne.

> **Révisé le 2026-08-31 — l'outil n'est pas `size-limit`.** Le gate est
> `scripts/gates/size-check.mjs` + `.size-budgets.json` (`npm run size:check`), qui bundle chaque entry
> avec **rolldown — le bundler du dépôt** — puis gzippe par `node:zlib`. Le motif est une question
> de fidélité : `size-limit` re-bundle avec **son** moteur, et aurait certifié un artefact que
> personne n'installe. Ici la mesure part de `dist/client/**`, ce que npm publie vraiment, et la
> chaîne mesurée est celle qui produit le paquet. Bénéfice second : zéro dépendance ajoutée.
>
> Le fichier de budgets porte aussi une `referenceKB` par entry — la mesure du jour du gel. Un
> seuil dit « ça passe » ; l'écart à la référence dit **ce qu'une brique nouvelle a coûté**, et
> c'est cette seconde information qui a servi : le NodefonyKernel pèse **+0,57 KB gzip** (17,68 →
> 18,25 KB, mesuré en retirant l'export du barrel publié), très en deçà des +6 KB budgétés —
> conséquence directe du choix de composer `Service` et `Syslog`, déjà présents dans le bundle,
> plutôt que de réécrire un bus et un journal pour le navigateur.

> **Révisé le 2026-10-09 — `nodefony/react` se mesure en INCRÉMENT au-dessus de `nodefony/client`.**
> Le budget de 10 KB visait le code PROPRE des hooks (« react+roles ≈ 6 KB », à côté d'un cœur
> client compté à part). Depuis que les fournisseurs construisent eux-mêmes la socket et le flux
> SSE, l'entry importe statiquement le client : mesurée seule, elle le comptait une seconde fois
> (12,3 KB, dont 1,2 KB de hooks). Une application React charge les deux ; ce qui compte est ce
> que `react` AJOUTE à la page. Le fichier de budgets déclare donc `base: "nodefony/client"` et
> le gate mesure gzip(client + react) − gzip(client) : **0,8 KB**. Le budget est **resserré à
> 3 KB** (référence 0,8) — laissé à 10 KB, il ne mordrait qu'après un décuplement des hooks.
>
> **Révisé le 2026-10-21 — `nodefony/debugbar` relevé à 40 KB** (référence 36,1). La barre est
> servie en script AUTONOME (`AppController`) : elle embarque sa propre copie de
> `NodefonySocket`, qui a gagné l'acquittement des abonnements, la sonde d'échec d'ouverture et
> l'alignement navigateur ↔ serveur avant la 10.0 — 36,1 KB mesurés, le code de la barre
> elle-même inchangé. Compacter son CSS embarqué ne rend que 0,57 KB ; amputer la socket pour
> une brique **dev-only**, qu'aucun utilisateur ne télécharge en production, serait un mauvais
> échange. Le budget qui protège l'utilisateur reste celui de `nodefony/client`, inchangé.
>
> **Révisé le 2026-11-01 — `nodefony/client` relevé à 32 KB, `nodefony/debugbar` à 47 KB**
> (décision de l'auteur). Le binaire temps réel (#618, ADR-0022 §2) entre dans la socket :
> négociation du codec de trame (`frameCodecNegotiation.ts`, ≈ 0,25 KB), anneau O(1) du journal
> de trames (`CircularBuffer`, ≈ 0,33 KB — mesuré 64,7 → 20,2 ns par trame), notices et ligne
> « format » de la description. Mesuré sur le `dist` publié : `client` **30,8 KB**, `debugbar`
> **45,3 KB**. L'écart contre le commit précédent, mesuré sur les sources par le même bundler, est de
> +1,0 KB pour `client` et +1,2 KB pour `debugbar` — après avoir sorti de l'entrée de base le JSON à convention
> d'octets et le base64url, que seul le codec binaire apporte désormais. La barre dépassait déjà ses
> 44 KB avant ce changement (44,1 KB à la source). La marge rendue (1,2 KB et 1,7 KB) couvre le lot serveur, qui
> ne touche pas le client. Le codec CBOR lui-même reste HORS de `nodefony/client` (sous-chemin
> `nodefony/cbor`, budget 6 KB inchangé) : une page qui ne l'active pas ne le télécharge pas.
>
> **Révisé le 2026-11-05 — `nodefony/client` relevé à 35 KB, `nodefony/debugbar` à 50 KB**
> (décision de l'auteur). La marge rendue le 2026-11-01 supposait que le lot suivant ne toucherait
> pas le client : c'était faux. Entrés depuis, côté navigateur : la suite du binaire temps réel
> (#618 — convention d'octets sur annonce du serveur, codec adopté tardivement par la socket
> partagée, comptage du fil, séries numériques), les membres d'un canal et l'éjection (#623), le
> typage de la socket et des hooks par contrat (#709, #711), le nonce CSP annoncé aux styles créés
> à l'exécution (#699). Mesuré sur le `dist` publié : `client` **33,8 KB**, `debugbar`
> **47,8 KB** — dépassements constatés avant toute modification de la barre, qui n'y ajoute que
> 0,1 KB (#719). La répartition par lot n'a PAS été mesurée : seul le total l'est. La barre embarque
> sa propre copie de la socket : sa marge (2,2 KB) est celle du client (1,2 KB) plus la sienne.
> Le gate n'est lancé que par la chaîne de release (`release.mjs`), pas en intégration continue —
> c'est pourquoi le dépassement est passé inaperçu pendant quatre jours.
>
> **Révisé le 2026-11-06 — `nodefony/debugbar` relevé à 58 KB, `nodefony/client` inchangé à
> 35 KB** (décision de l'auteur). La barre devient l'outil de diagnostic du navigateur : une
> connexion par onglet (#720), et trois onglets refaits en cartes sur le modèle de la console.
> Coût de chaque lot, mesuré sur les sources par le même bundler (minifié, gzip 9) :
>
> | Lot                                                                         | `debugbar` | `client`  |
> | --------------------------------------------------------------------------- | ---------- | --------- |
> | Départ (dernier état poussé)                                                | 48,06      | 33,57     |
> | La socket dit ce qu'elle perd, son journal garde l'accueil (#720)           | +0,43      | +0,44     |
> | Onglet Sockets : ce que chaque socket sait d'elle-même (#720)               | +2,20      | —         |
> | Les flux SSE rejoignent l'onglet (#720)                                     | +0,25      | —         |
> | Deux onglets « Nodefony Socket » et « Nodefony SSE » (#720)                 | +0,89      | —         |
> | Runtime : le résumé de la page « Runtime & Lancement », règle `runtimeMode` | +2,44      | +0,16     |
> | Perf : une carte par mesure, minutage de la page                            | +1,25      | —         |
> | Nodefony client : six cartes, utiles avec ou sans noyau                     | +1,20      | —         |
> | Factorisation (variables sur l'hôte, `[hidden]` unique, grilles partagées)  | −0,23      | —         |
> | **Arrivée** (`dist` publié : 56,5 et 34,4)                                  | **56,49**  | **34,17** |
>
> La factorisation ne rend presque rien, et c'est attendu : gzip compressait déjà les
> répétitions du CSS. Le poids est le CONTENU (aides en français, cartes, lectures du serveur),
> pas de la duplication. La règle du mode d'exécution (`runtimeMode`) passe au cœur, appelée par
> la console et par la barre, d'où les 0,16 KB du client. La barre reste **dev-only** : aucun
> utilisateur ne la télécharge en production, et le budget qui le protège, celui du client, n'a
> pas bougé. Marge laissée : 1,5 KB — le prochain onglet repassera par une décision.
>
> **Révisé le 2026-11-15 — `nodefony/client` relevé à 40 KB, `nodefony/debugbar` à 64 KB**
> (décision de l'auteur). Dépassement constaté à l'estampille de la `10.0.0-beta.7` : `client`
> **36,5 KB**, `debugbar` **60,2 KB** sur le `dist` publié, contre **34,4** et **56,5** pour la
> `10.0.0-beta.6` publiée (tarball npm, même bundler). Coût de chaque lot, mesuré sur les sources
> à chaque commit qui touche le client (minifié, gzip 9) :
>
> | Lot                                                                               | `client`  | `debugbar` |
> | --------------------------------------------------------------------------------- | --------- | ---------- |
> | Départ (`v10.0.0-beta.6`)                                                         | 34,17     | 56,49      |
> | La barre voit les sockets privées de la page et mesure celle qu'on choisit (#747) | +0,09     | +0,16      |
> | Journal de socket de la barre : une phrase par trame, mis à jour en direct (#747) | +0,07     | +1,63      |
> | Un transport remplacé ne touche plus à la socket (#747)                           | +0,06     | +0,06      |
> | Présence d'un canal côté navigateur, lecteur et vue isomorphes (#760)             | +1,43     | +1,34      |
> | Refus nommé d'un tableau typé autre que `Uint8Array` (#760)                       | +0,30     | +0,31      |
> | Session portée sur la socket depuis Node par l'option `headers` (#747)            | +0,20     | +0,21      |
> | **Arrivée** (`dist` publié : 36,5 et 60,2)                                        | **36,32** | **60,20**  |
>
> Toutes des capacités voulues, fermées par leur ticket. Les amaigrir n'était pas l'échange :
> sortir la présence vers son propre sous-chemin toucherait la surface temps réel gelée (#702)
> — une rupture, pour 1,4 KB. Marge laissée : 3,5 KB (`client`), 3,8 KB (`debugbar`).
> **Le gate entre en intégration continue** (job `checks` de `node.js.yml`, après le build) : il ne
> vivait que dans `release.mjs`, et c'est la deuxième fois qu'un dépassement n'est vu qu'à
> l'estampille. Désormais il tombe sur le commit qui le provoque, quand la décision est encore
> bon marché.
>
> **Révisé le 2026-12-14 — `nodefony/debugbar` relevé à 65 KB, `nodefony/client` inchangé à
> 40 KB** (décision de l'auteur, #1299). La barre était à 64,00 KB sur `dev` : zéro marge, quand
> la révision précédente en laissait 3,8. Coût de chaque lot de #1299, mesuré sur les sources par
> le même bundler (minifié, gzip 9) :
>
> | Lot                                                                               | `client`  | `debugbar` |
> | --------------------------------------------------------------------------------- | --------- | ---------- |
> | Départ (`dev`)                                                                    | 39,21     | 64,00      |
> | Une socket par zone : le pair fournit tard l'action d'un voisin (`resolveAction`) | +0,04     | +0,04      |
> | La page tient la socket à plusieurs (`hold`), et le Provider React la tient       | +0,16     | +0,15      |
> | **Arrivée**                                                                       | **39,41** | **64,19**  |
>
> Deux capacités voulues par le ticket, qui ne s'amaigrissent pas : `hold` évite à un site grand
> public de garder une socket ouverte sur chaque écran qui n'en fait rien, et la barre embarque sa
> propre copie de la socket, donc chaque octet du client s'y retrouve. La barre reste
> **dev-only** ; le budget qui protège l'utilisateur, celui du client, n'a pas bougé (marge
> 0,6 KB). Marge laissée à la barre : 0,8 KB — le prochain ajout au client la consommera, et
> repassera par une décision.
>
> **Révisé le 2026-12-20 — `nodefony/client` relevé à 41 KB** (décision de l'auteur, #917). Le
> client pesait 39,8 KB sur `dev` (CI du commit qui ouvre le bus typé, #916) : 0,2 KB de marge.
> Le cycle de vie des services du noyau client (`onBoot` / `onTerminate` / `clean`, #917) en
> coûte 0,31 après compactage (une seule porte d'appel, aucune méthode à usage unique : −0,06) ;
> arrivée **40,11 KB**. La capacité est voulue : sans elle, un service de page garde ses minuteurs
> et ses écouteurs jusqu'à la fermeture de l'onglet. Marge laissée : 0,9 KB.
> **La lib média n'entre PAS dans ce budget** (#1258) : elle arrive par ses PROPRES sous-chemins
> `@nodefony/media/…` (paquet à part, expérimental), chacun avec son budget dans `.size-budgets.json`, mesuré en INCRÉMENT
> sur le client (`base`) — une page qui ne l'importe pas n'en paie pas un octet. Ce qui la ferait
> déborder ici, c'est une ligne qui la tire depuis le barrel du client : à refuser.
>
> **Révisé le 2026-12-30 — le code à la demande ne compte plus dans un budget** (#1417). Le gate
> réunissait en un seul fichier tout ce qu'une entry peut atteindre, `import()` compris : il
> refusait une entry justement parce qu'elle était bien découpée. Il juge maintenant ce que la page
> télécharge en l'important — l'entry et ses imports STATIQUES, à toute profondeur — et affiche la
> part à la demande à côté. Un module importé des deux façons reste compté. Aucun budget ne bouge :
> les sept entries de ce jour n'ont pas de code à la demande, leur mesure est identique.
>
> Un dépassement de budget = blocker de release, pas un warning.
> L'implémentation Phase 3.2 commence par un **prototype + mesure** avant tout engagement de code
> définitif (garde-fou déjà acté dans la vision).

### D11 — Convergence Studio par incréments — jamais de big-bang

Ordre gelé (chaque étape livre un produit vert, méthode realtime) :

1. **10.0.0 (design only)** : D4 (façade nettoyée) + budgets D10 outillés. Studio inchangé.
   ~~Publier `INodefonyKernel` (types)~~ — **révisé** : le contrat sort de la surface publiée tant
   que rien ne l'exerce (cf D2). Il y revient à l'étape 4, une fois Studio porté dessus.
2. **Phase 3.2a** : `ApiClient` core (D8.1) — Studio le consomme via un alias local le temps de
   migrer ses imports ; le debug-client naît directement dessus.
3. **Phase 3.2b** : `new NodefonyKernel` minimal (registre + lifecycle + identité D9) — le
   **debug-client est le 1ᵉʳ consommateur pur** (client neuf, zéro legacy).
4. **Phase 3.2c** : `RootStore` Studio devient un consommateur du kernel (la reaction identité
   et la composition migrent dans le kernel ; les stores restent, amincis en adaptateurs).
   Critère : suite e2e Studio verte sans régression.

> **Fait.** La reaction MobX ne fait plus que DÉCLARER l'identité au kernel
> (`setIdentity({ key })`) ; ce qui reste dans le magasin est ce qui lui appartient vraiment — la
> purge de SES caches, sur `onIdentityChange`. Un gate d'architecture
> (`studio/nodefony/tests/unit/clientKernelAdoption.test.ts`) refuse le retour de la règle dans
> l'application : réintroduire un `realtime.disconnect()` dans le magasin, recomposer la socket hors
> du noyau ou cesser de déclarer l'identité font chacun tomber leur propre cas. Le débranchement a
> été joué, les trois rougissent.

**Pourquoi le debug-client en premier** : un consommateur neuf valide le contrat sans le biais
du legacy ; Studio migre ensuite sur un kernel déjà rodé — le contraire (migrer Studio d'abord)
ferait du kernel un moule du legacy Studio.

## Alternatives écartées

| Alternative                                              | Pourquoi écartée                                                                                                                                                                                                          |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Transplanter le Kernel serveur dans le navigateur** | Routeur/firewall/ORM/serveurs n'ont pas d'existence navigateur ; le Kernel back pèse et suppose un process. L'isomorphisme de Nodefony = même modèle mental, pas même binaire.                                            |
| **B. DI à décorateurs côté client**                      | `reflect-metadata` + metadata emit = poids et complexité sans gain vs composition explicite ; contredit la décision Studio éprouvée (cf. la décision Studio citée plus haut) ; l'injector est déjà exclu du build client. |
| **C. Package séparé `@nodefony/client`**                 | Déjà tranché : subpaths du core = tree-shaking par entry, couplage de version = avantage (type-safety end-to-end), 1 package à maintenir (solo). P13.3 supprimé.                                                          |
| **D. Statu quo — chaque app garde sa glue**              | C'est le drift qu'on tue : 1 511 lignes non réutilisables, `ApiClient` à réécrire par app, et une règle de sécurité (D9) dont la présence dépend du copier-coller. Inacceptable une fois le contrat publié.               |
| **E. Framework front complet (routing/rendu possédés)**  | Ligne rouge D1 : se battre contre React/Vue/Angular est perdu d'avance ; la valeur de Nodefony côté client est l'infra (socket, api, observabilité, identité), pas la vue.                                                |
| **F. Implémenter maintenant (pas design only)**          | La Phase 0 release a un chemin critique (0.6 revue realtime, 0.7 Dockerfile DoD) ; le contrat suffit à stopper le drift et ne bloque personne. L'implémentation sans consommateur neuf (debug-client) serait spéculative. |

## Conséquences

**Positives**

- Le contrat client est **gelé avant** d'être rendu public — plus de câblage artisanal érigé en
  API de fait ; le drift front s'arrête à la source.
- Symétrie back/front assumée : même modèle mental (kernel, services, lifecycle, événements),
  même mécanique d'extension typée (augmentation de module, comme ADR-0006).
- La sécurité d'identité (D9) et l'hygiène 401 (D8) valent **par construction** pour toute app.
- L'observabilité full-stack corrélée devient une propriété du framework — et le socle de la
  Phase 12 (IA).
- Studio cesse d'être « la référence de fait qui dérive » pour devenir le consommateur de
  référence d'un contrat.

**Négatives / risques assumés**

- Un contrat types-only peut diverger du besoin réel tant qu'aucun runtime ne l'éprouve →
  mitigé par D11 (debug-client 1ᵉʳ consommateur, contrat minimal v1, extension par augmentation).
- La remontée d'`ApiClient` dans le core est une généralisation délicate (il embarque des choix
  Studio : notifications, pont socket) → mitigée par l'ordre D11.2 (alias local, migration douce)
  et par le découpage options/callbacks déjà présent dans son constructeur.
- Budget bundle : +1 brique dans le barrel client → gate D10 **avant** tout merge Phase 3.2.
- Breaking 10.0.0 (D4, suppression du default client) → coût mesuré nul aujourd'hui, à noter
  dans le changelog de la 10.

**Critères d'acceptation de l'implémentation (Phase 3.2 — repris de cet ADR)**

1. Prototype + `size-limit` : budgets D10 tenus, mesures dans le message de commit.
2. **Studio** — l'application réelle — tourne sur `new NodefonyKernel` : c'est elle qui éprouve
   l'architecture, le debug-client n'ayant ni identité qui bascule, ni caches à purger.
3. Studio migré (D11.4) : e2e vertes, `RootStore` ≤ ~80 lignes (composition déléguée au kernel),
   la reaction identité supprimée au profit d'`onIdentityChange`.
4. Le contrat est **rendu au barrel client** — `src/nodefony/src/tests/clientSurfaceExercised.test.ts`
   passe au vert avec l'export remis, ce qui prouve mécaniquement que quelqu'un le tient — et le
   smoke test de parité release (npm pack → install vierge → `tsc --noEmit`) type-check un
   `import type { INodefonyKernel } from "nodefony/client"`.

## Références

- Code (ancrages vérifiés 2026-07-03) : `src/nodefony/package.json` (exports browser+subpaths) ·
  `src/nodefony/src/client/index.ts` (façade à supprimer) · `tsconfigClient.json`
  (garantie `types:[]` + shims) · `createClientConfig` (alors dans `rollup.config.ts`,
  aujourd'hui `rolldown.config.ts`) ·
  `studio/frontend/src/stores/RootStore.ts` (composition manuelle ; :31 pas de DI front ;
  :104-156 cycle identité) · `studio/frontend/src/services/ApiClient.ts` (à remonter) ·
  `src/nodefony/src/kernel/MEMORY.md:40` (hooks lifecycle back).
- ADR : [0003](0003-orm-core-abstraction-repository-multi-orm.md) (abstraction par contrat),
  [0006](0006-configuration-unifiee-env-override.md) (augmentation de module typée, format spec).
- Le protocole de la socket : [`@nodefony/realtime` — protocole](../../src/packages/@nodefony/realtime/docs/protocole.md).
- Le contrat client livré : `src/nodefony/src/client/`.
- Release : `docs/release/nodefony-10.md` §6bis (pipeline pack, smoke test de parité).
