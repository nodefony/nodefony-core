---
name: nodefony-client
metadata:
  version: 1.4.0
description: >
  Carte de la lib cliente d'une application Nodefony — ce qui tourne dans la page : noyau client
  et ses services, socket temps réel, flux SSE, connexion, rôles, CBOR, journaux remontés, et les
  liaisons React, Vue, Svelte et Angular. Dit quelle entrée importer (`nodefony/client`, jamais
  `nodefony` dans une page), quelle brique prendre, ce qui est partagé avec le serveur, ce qui
  rate sans un message, et où lire le détail installé. À charger AVANT d'écrire du code qui
  s'exécute dans le navigateur. Déclencheurs : "code front", "quoi importer dans une page",
  "côté client", "nodefony/client", "NodefonySocket", "noyau client", "NodefonyKernel", "service du navigateur", "isomorphe",
  "partager du code avec le serveur", "hook React", "composable Vue", "Svelte", "Angular",
  "la socket ne reçoit rien", "deux connexions WebSocket", "has no exported member",
  "rôles dans l'interface".
---

# nodefony-client — ce qui tourne dans la page, par la lib

> 🧭 **Arrivé ici directement ? Charge aussi `nodefony-dev`** (la conduite commune). Pour VOIR et
> mesurer l'écran, `nodefony-browser`.

> **Maintenance** : vérité courante, jamais un journal. Éditer en place ; historique = `git log`.
> Cette page est une CARTE : le détail vit dans la documentation INSTALLÉE avec le paquet, et les
> signatures dans ses `.d.ts`. En cas d'écart, les types installés gagnent et cette page se
> corrige. Chaque `import` de ses blocs de code est confronté aux `exports` du paquet par un test.

La documentation installée ne se voit pas d'un `rg` (elle vit sous `node_modules`). Une commande
la trouve et rend son chemin — **exécute-la, puis lis la section indiquée** :

```bash
node node_modules/@nodefony/devkit/skills/nodefony-dev/scripts/docs.mjs --open client
node node_modules/@nodefony/devkit/skills/nodefony-dev/scripts/docs.mjs --open react-hooks
node node_modules/@nodefony/devkit/skills/nodefony-dev/scripts/docs.mjs socket subscribe
```

## 1. Quand m'utiliser — et quand passer la main

| Besoin                                                                     | Où                                        |
| -------------------------------------------------------------------------- | ----------------------------------------- |
| savoir QUOI importer dans une page, et depuis quelle entrée                | **ici** (§ 2, § 3)                        |
| composer le noyau client, y ranger un service du navigateur                | **ici** (§ 4)                             |
| partager une règle, un type ou un contrat entre la page et le serveur      | **ici** (§ 5)                             |
| un écran muet, une connexion en double, une erreur de type à l'import      | **ici** (§ 6)                             |
| ouvrir un canal, une route appelée par la socket, un flux SSE côté SERVEUR | `nodefony-add-realtime-channel`           |
| afficher qui est en ligne                                                  | `nodefony-add-realtime-presence`          |
| des octets sur la socket (image, son, mesures), le codec CBOR              | `nodefony-add-realtime-binary`            |
| une page de connexion, un second facteur, le retour après connexion        | `nodefony-authentication`                 |
| une notification dans l'application, un courriel, un SMS                   | `nodefony-notification`                   |
| réserver une route ou une page à des rôles (l'autorité, côté serveur)      | `nodefony-protect-route`                  |
| son, lecteur vidéo, console de mixage, conteneurs MP4 (`nodefony/media`)   | le skill de la lib média, une fois livrée |
| VOIR l'écran, lire sa console, mesurer un contraste                        | `nodefony-browser`                        |

**Ordre de lecture selon la tâche** — ne lis que ta ligne. Les sections nommées sont celles de
la page `client` installée, sauf mention.

| Tâche                                                        | Lire, dans l'ordre                                                                   |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| brancher la socket dans un front                             | § 3, § 4, puis `client` « Démarrage rapide » et la page de ton front (§ 2)           |
| lire un canal dans un composant                              | § 3, puis la page de ton front ; le canal lui-même → `nodefony-add-realtime-channel` |
| appeler une route par la socket plutôt que par `fetch`       | `client` « Les quatre façons de parler au serveur », § 6                             |
| un service du navigateur qui vit aussi longtemps que la page | § 4, puis `client` « `NodefonyKernel` » et la page `service`                         |
| montrer ou cacher selon les rôles                            | § 5, puis `client` « Les rôles isomorphes »                                          |
| suivre un flux SSE                                           | `client` « `NodefonySse` », § 6                                                      |
| faire remonter les erreurs de la page au journal du pod      | `client` « Les journaux de l'onglet, remontés au pod », § 6                          |
| « le composant ne reçoit rien », « deux connexions »         | § 6, puis `client` « Pièges »                                                        |

## 2. Les entrées, et où chacune tourne

Le paquet `nodefony` porte DEUX faces : le serveur et le navigateur. Une page n'importe que des
entrées de la face navigateur. **Il n'existe pas de paquet client séparé**, ni de sous-chemin
sous `nodefony/client/` : chaque front a sa propre entrée.

| Entrée              | Tourne                              | Contient                                                                                                         | Page installée      |
| ------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------- |
| `nodefony/client`   | navigateur, et Node (tests, agents) | noyau client, socket, SSE, connexion, présence, journaux, contrats, socle `observe*` commun aux quatre fronts    | `client`            |
| `nodefony/react`    | navigateur (React ≥ 18)             | `NodefonyProvider` et les hooks `useNodefony*`                                                                   | `react-hooks`       |
| `nodefony/vue`      | navigateur (Vue ≥ 3.5)              | plugin `nodefonyVue` et les composables `useNodefony*`                                                           | `vue-composables`   |
| `nodefony/svelte`   | navigateur (Svelte ≥ 5.7)           | `configureNodefony` et les valeurs `nodefony*` (lues par `.current`)                                             | `svelte-reactivite` |
| `nodefony/angular`  | navigateur (Angular ≥ 20)           | `provideNodefony` et les fonctions `injectNodefony*`                                                             | `angular-services`  |
| `nodefony/roles`    | les deux                            | `hasRole`, `hasAnyRole`, `hasAllRoles`, `RoleSet`, `RoleRegistry`                                                | `client` (rôles)    |
| `nodefony/cbor`     | les deux (une version par face)     | `CBOR_FRAME_CODEC`, `encodeCbor`, `decodeCbor` — hors de `nodefony/client` : seule la page qui l'importe le paie | `cbor`              |
| `nodefony/syslog`   | les deux                            | règles de LECTURE des journaux (pour un visualiseur de journal)                                                  | `syslog`            |
| `nodefony/debugbar` | navigateur, développement           | la barre de debug, montée par le framework — rarement à importer soi-même                                        | `debugbar`          |
| `nodefony`          | **le serveur**                      | la face Node : noyau, modules, contrôleurs. Dans une page, voir § 6, piège 1                                     | —                   |

Chaque front n'importe que SON entrée : les autres ne partent pas dans le bundle, et leurs
dépendances (`react`, `vue`, `svelte`, `@angular/core`) sont facultatives au paquet.

**Vérifie d'abord ce que la version installée déclare** : la clé `exports` de
`node_modules/nodefony/package.json`. Une entrée absente n'existe pas, quoi qu'en dise un exemple
trouvé ailleurs. Pour une signature, suis le chemin `types` de l'entrée : le `.d.ts` porte la
documentation de chaque symbole (`node_modules/nodefony/dist/client/types/src/client/` pour la
face navigateur).

**Aucune liaison ne contient de règle** : React, Vue, Svelte et Angular traduisent le même socle
`observe*` de `nodefony/client` dans leur langue (état, ref, signal, valeur `.current`). Mêmes
noms, mêmes garanties d'un front à l'autre. Un écran sans framework emploie le socle directement.

## 3. Quel besoin → quelle brique

| Je veux…                                                      | La brique                                                                                                                                                                                                                   | Entrée             |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| tenir l'application : socket, journal, identité, services     | `new NodefonyKernel({ realtime: { url } })` (§ 4)                                                                                                                                                                           | `nodefony/client`  |
| UNE socket pour toute la page                                 | le noyau, ou `NodefonySocket.shared({ url })` — jamais deux `new`                                                                                                                                                           | `nodefony/client`  |
| des canaux de PLUSIEURS contrôleurs d'une même zone           | UNE socket, sur la route de l'un d'eux : elle joint toute la zone (`nodefony-add-realtime-channel`)                                                                                                                         | `nodefony/client`  |
| plusieurs parties de la page TIENNENT la même socket          | `const release = socket.hold()` — le DERNIER `release()` la ferme ; React : `<NodefonyProvider url hold>` autour des écrans                                                                                                 | `nodefony/client`  |
| un écran SANS socket a besoin d'UN appel (bouton d'accueil)   | `await socket.hold((s) => s.request("tv.show", p))` — tient, attend l'accueil du serveur, appelle, relâche (succès ou échec) ; jamais `connect()`, qui la garderait ouverte pour toujours                                   | `nodefony/client`  |
| typer les canaux de PLUSIEURS contrôleurs d'une même zone     | `NodefonySocket.fromContract<TvContract & AmpliContract>({ url, shared: true })` — leurs contrats par intersection ; côté serveur, chaque contrôleur liste ses actions (`static readonly serverMethods`), sinon `-32601`    | `nodefony/client`  |
| des canaux de DEUX zones du pare-feu                          | une socket par zone (`shared({ url })` sur une route de chacune) — ou le serveur relaie (`nodefony-add-realtime-channel`)                                                                                                   | `nodefony/client`  |
| recevoir un canal                                             | `subscribe(canal)` ET `on(canal, h)` — ou le hook du front, qui fait les deux                                                                                                                                               | client ou le front |
| la dernière valeur d'un canal dans un composant               | `useNodefonyChannelData` / `nodefonyChannelData` / `injectNodefonyChannelData`                                                                                                                                              | le front           |
| appeler une route du serveur par la socket                    | `socket.get` / `post` / `put` / `patch` / `delete(chemin, …)`                                                                                                                                                               | `nodefony/client`  |
| appeler une action RPC par son nom                            | `socket.request(nom, params)`                                                                                                                                                                                               | `nodefony/client`  |
| abandonner une action LONGUE (panneau fermé, nouvelle saisie) | `socket.request(nom, params, { signal })` — la promesse rejette tout de suite, le serveur reçoit `$/cancelRequest` ; l'action ne s'arrête que si elle DÉCLARE l'appel (`call: IRpcCall` en dernier paramètre, côté serveur) | `nodefony/client`  |
| typer canaux, routes et actions par UN contrat                | `NodefonySocket.fromContract<C>({ url })`, `C extends IRealtimeContract`                                                                                                                                                    | `nodefony/client`  |
| l'identité RÉSOLUE par le serveur (rôles compris)             | `socket.identity`, `onIdentity(h)`, `useNodefonyIdentity()`                                                                                                                                                                 | client ou le front |
| les messages adressés à CE compte                             | `socket.onUser(h)`                                                                                                                                                                                                          | `nodefony/client`  |
| un flux SSE                                                   | `new NodefonySse(url)`, ou `useNodefonySse(url)` et ses jumeaux                                                                                                                                                             | client ou le front |
| se connecter sans écrire de `fetch`                           | `NodefonyLogin` — détail → `nodefony-authentication`                                                                                                                                                                        | client ou le front |
| montrer ou cacher selon un rôle                               | `hasRole`, `hasAnyRole`, `RoleSet` sur `identity.roles`                                                                                                                                                                     | `nodefony/roles`   |
| les erreurs de la page dans le journal du pod                 | `installSyslogUplink`, `installErrorCapture`                                                                                                                                                                                | `nodefony/client`  |
| des styles sous une politique de sécurité du contenu stricte  | `readCspNonce()`, `adoptStyles(css, racine)`                                                                                                                                                                                | `nodefony/client`  |
| un retour sûr après une redirection                           | `safeRedirectPath(chemin)`                                                                                                                                                                                                  | `nodefony/client`  |
| une clé d'idempotence, un chemin à paramètres                 | `createIdempotencyKey()`, `fillRoutePath(gabarit, params)`                                                                                                                                                                  | `nodefony/client`  |
| l'état de la socket en mots (diagnostic, console)             | `socketSnapshot(socket)` puis `describeSocket(instantané)`                                                                                                                                                                  | `nodefony/client`  |

Les noms courants, rangés par entrée — tous publiés, un test le vérifie :

```ts
import {
  NodefonyKernel,
  NodefonySocket,
  NodefonySse,
  NodefonyLogin,
  Service,
  Syslog,
  RpcError,
  connectShared,
  observeChannelData,
  socketSnapshot,
  describeSocket,
  installSyslogUplink,
  installErrorCapture,
  createIdempotencyKey,
  fillRoutePath,
  safeRedirectPath,
  readCspNonce,
  adoptStyles,
} from "nodefony/client";
import type {
  INodefonyKernel,
  INodefonyKernelService, // cycle d'un service : onBoot / onTerminate / clean
  IRealtimeContract,
  NodefonyKernelServices,
  RealtimeIdentity,
  RealtimeState,
} from "nodefony/client";
import { hasAnyRole, RoleSet } from "nodefony/roles";
import {
  NodefonyProvider,
  useNodefony,
  useNodefonyState,
  useNodefonyIdentity,
  useNodefonyChannelData,
  useNodefonyKernel,
} from "nodefony/react";
import {
  nodefonyVue,
  useNodefonyChannelData as useVueChannelData,
} from "nodefony/vue";
import { configureNodefony, nodefonyChannelData } from "nodefony/svelte";
import { provideNodefony, injectNodefonyChannelData } from "nodefony/angular";
import { CBOR_FRAME_CODEC } from "nodefony/cbor";
```

## 4. Le noyau client — tout commence là

`NodefonyKernel` tient la couche technique de la page : la socket, le journal, l'identité
déclarée, les services du navigateur. Il ne possède JAMAIS le rendu, le routage ni l'état
métier : le front reste maître de la vue. Il se construit par `new`, une fois, au point d'entrée
du front — jamais un singleton de module, qu'un rechargement à chaud dédoublerait.

```ts
import { NodefonyKernel } from "nodefony/client";

export const kernel = new NodefonyKernel({
  realtime: { url: "/api/live/realtime" },
  connectOnBoot: false, // socket authentifiée : c'est la connexion qui l'ouvre
});
await kernel.boot();

// À la connexion, au changement de compte, à la déconnexion (null) :
kernel.setIdentity({ key: "user-42" });
```

- **`key` est la clé STABLE du compte**, jamais un objet de profil : sur un vrai changement de
  clé, et lui seul, le noyau ferme la socket et en rouvre une — sinon le pont de la socket
  rejouerait des requêtes avec les droits du compte précédent. Un profil rafraîchi garde sa clé.
- **La socket du noyau appartient au noyau** (`kernel.get("realtime")`) : ne l'ouvre ni ne la
  ferme toi-même.
- **Le front reçoit le noyau, pas une seconde socket** : `<NodefonyProvider kernel={kernel}>`,
  `app.use(nodefonyVue, { kernel })`, `configureNodefony({ kernel })`, `provideNodefony({ kernel })`.
  Sans noyau, ces fournisseurs acceptent `client` (une socket) ou `url` (ils la fabriquent) ;
  l'ordre de préférence est `kernel`, puis `client`, puis `url`.

### Un service du navigateur, rangé dans le noyau

Un service qui vit aussi longtemps que la page (un client d'API, le moteur audio de
`nodefony/media`, un cache) se range dans le noyau, sous un nom TYPÉ par augmentation du registre
— le même mécanisme que la configuration d'un module côté serveur :

```ts
import { Service } from "nodefony/client";
import { kernel } from "./kernel"; // le noyau composé au point d'entrée

export class CatalogService extends Service {
  constructor() {
    super("catalog");
  }
}

declare module "nodefony/client" {
  interface NodefonyKernelServices {
    catalog?: CatalogService;
  }
}

kernel.set("catalog", new CatalogService());
const catalog = kernel.get("catalog"); // CatalogService | undefined
```

- `Service` est la MÊME classe de base qu'au serveur : `log()`, `fire()`, `on()`, conteneur et
  journal — la page `service` installée en donne le modèle.
- **Le noyau prévient ses services** de son démarrage et de son arrêt, par trois méthodes
  FACULTATIVES (contrat structurel `INodefonyKernelService`, aucun héritage demandé) :
  `onBoot(kernel)`, `onTerminate(kernel)`, `clean()`. Un service qui n'en déclare aucune ne coûte
  rien ; un `Service` composé tel quel est libéré par son propre `clean()`.

  | Moment                                                      | Ce que le noyau appelle                                  | Ordre            | Attendu ?                                    |
  | ----------------------------------------------------------- | -------------------------------------------------------- | ---------------- | -------------------------------------------- |
  | `boot()`, après l'événement `onBoot`                        | `onBoot(kernel)`                                         | d'enregistrement | oui, un par un, avant la socket et `onReady` |
  | `set()` après ce point                                      | `onBoot(kernel)` du nouveau                              | —                | non                                          |
  | `set()` d'une AUTRE instance, même nom                      | `onTerminate` (si démarrée) puis `clean()` de l'ancienne | —                | non                                          |
  | `terminate()` / `pagehide`, après l'événement `onTerminate` | `onTerminate(kernel)` si démarré, puis `clean()`         | INVERSE          | non — la page n'accorde aucun délai          |

  ```ts
  export class LiveCart implements INodefonyKernelService {
    #timer: ReturnType<typeof setInterval> | null = null;
    onBoot(kernel: INodefonyKernel): void {
      this.#timer = setInterval(() => void this.refresh(), 30_000);
    }
    clean(): void {
      if (this.#timer !== null) clearInterval(this.#timer);
      this.#timer = null;
    }
    async refresh(): Promise<void> {
      /* … */
    }
  }
  kernel.set("cart", new LiveCart());
  ```

  - Quand `onReady` est émis, les services sont PRÊTS. Un `onBoot` long retarde donc la socket et
    `onReady` : lancer le travail long sans le rendre (`void this.load()`).
  - Un point d'entrée qui lève ou rejette est journalisé en `ERROR` dans `kernel.syslog`
    (`service « cart » : onBoot a échoué — …`) ; les autres services sont appelés quand même.
  - `terminate()` pendant le démarrage : les services pas encore démarrés ne reçoivent pas
    `onTerminate`, mais TOUS reçoivent `clean()` — une ressource peut naître au constructeur.
  - Un `onTerminate` asynchrone retarde le `clean()` de SON service seulement.
  - La socket `realtime` n'entre PAS dans ce cycle : partagée par URL avec la barre de debug, elle
    est connectée et déconnectée par le noyau lui-même.
  - `set()` sur un noyau terminé n'enregistre rien.

  Les événements du noyau, typés : `onBoot`/`onReady`/`onTerminate` reçoivent le noyau,
  `onIdentityChange` reçoit `(identity, previous)`, `onVisibility` et `onOnline` un `boolean`.

- **Les services se parlent par le bus du noyau** : l'application déclare ses événements par
  augmentation, comme ses services, puis `kernel.fire(nom, ...args)` publie et `kernel.on(nom, h)`
  reçoit — arguments typés aux deux bouts. Les six noms du noyau sont RÉSERVÉS : `fire` les refuse
  au compilateur et lève une `TypeError` à l'exécution, parce que d'autres libèrent leurs
  ressources ou purgent leurs caches sur la parole du noyau.

  ```ts
  declare module "nodefony/client" {
    interface NodefonyAppEvents {
      onCartChange: [count: number];
    }
  }
  kernel.on("onCartChange", (count) => badge.update(count)); // count: number
  kernel.fire("onCartChange", 3);
  ```

- **Deux identités, à ne pas confondre** : celle que l'application DÉCLARE au noyau
  (`useNodefonyKernelIdentity()`, suit les changements de compte) et celle que le serveur a
  RÉSOLUE à l'accueil de la socket (`useNodefonyIdentity()`, porte les rôles).

## 5. L'isomorphisme — une règle écrite une fois, exécutée des deux côtés

Le code qui ne touche ni au DOM ni au système de fichiers est écrit UNE fois et tourne dans la page
comme dans le serveur. C'est ce qui empêche deux copies d'une même règle de diverger.

| Partagé (même code des deux côtés)                                                      | Pourquoi                                                                                            |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| le contrat temps réel de l'application (`IRealtimeContract`, un fichier de TYPES seuls) | le contrôleur et la page compilent contre la même forme : une dérive casse la compilation           |
| les rôles (`nodefony/roles`)                                                            | le serveur décide, la page affiche — avec la même règle                                             |
| `Service`, `Container`, `Syslog`, `Pdu`                                                 | un service et un journal se lisent pareil des deux côtés ; les entrées se corrèlent par `requestId` |
| `createIdempotencyKey`, `fillRoutePath`, `safeRedirectPath`                             | la clé, le chemin et la redirection qu'un serveur vérifie sont ceux que la page fabrique            |
| le protocole de la socket (JSON-RPC 2.0, `JsonRpcPeer`)                                 | le même moteur côté serveur : seul le transport des octets diffère                                  |

| Jamais dans une page                           | Pourquoi                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------- |
| la face serveur (`import … from "nodefony"`)   | elle tire le noyau serveur, ses modules, Node — § 6, piège 1                    |
| un paquet `@nodefony/*` (http, security, ORM…) | ce sont des modules du SERVEUR ; leur réponse arrive par la socket ou par HTTP  |
| un secret                                      | le bundle d'une page est PUBLIC                                                 |
| une décision d'accès                           | le serveur est l'autorité ; un rôle affiché n'ouvre aucune route (§ 6, piège 9) |

Un fichier partagé se range à part (un dossier de types ou de règles pures), n'importe que
`nodefony/client` ou `nodefony/roles`, et est importé par le contrôleur ET par la page.

## 6. Ce qui rate SANS UN MESSAGE

1. **`import … from "nodefony"` dans une page.** Le `tsconfig` d'une application générée sert au
   serveur et au front, sans la condition `browser` : TypeScript lit la face SERVEUR (`has no
exported member 'NodefonySocket'`), quand le bundler, lui, résout la face navigateur — la page
   marche, le typecheck rougit. Pire : un nom présent des deux côtés (`Service`, `Syslog`) se type
   sur la classe du serveur, sans erreur. Dans une page : toujours `nodefony/client` (ou l'entrée
   du front), jamais `nodefony`.
2. **Une entrée inventée** : `nodefony/realtime`, `nodefony/client/react`, `nodefony/hooks`
   n'existent pas. La liste est au § 2, la vérité dans `exports`.
3. **`on(canal, h)` sans `subscribe(canal)`** : rien n'arrive, aucune erreur — le serveur ne pousse
   pas un canal qu'on ne lui a pas demandé. Les hooks des fronts font les deux ; à la main, les deux.
4. **Deux connexions pour la même page** : deux `new NodefonySocket(…)`, ou un composant qui en
   fabrique une. Une page = une socket (le noyau, ou `NodefonySocket.shared`). Les options de
   `shared()` ne comptent qu'à la PREMIÈRE création : un `codec` passé ensuite est ignoré.
5. **`socket.disconnect()` au démontage d'un composant** coupe la socket de TOUTE la page, et
   efface l'identité. Un composant libère SON abonnement (le `dispose` rendu, ou le hook) ; la
   socket appartient au noyau ou au point d'entrée. Sans noyau ni fournisseur, chaque partie qui
   s'en sert la TIENT, et la fonction rendue va au nettoyage du front : React
   `useEffect(() => socket.hold(), [socket])` (ou `<NodefonyProvider url hold>` autour des
   écrans), Vue `onScopeDispose(socket.hold())`, Svelte `$effect(() => socket.hold())`, Angular
   `inject(DestroyRef).onDestroy(socket.hold())`. Le dernier ferme ; un remontage aussitôt (double
   montage React) ne coupe pas. Une socket ouverte par `connect()` (noyau, `NodefonyProvider`
   sans `hold`, plugin Vue, `configureNodefony`, `provideNodefony`) reste à son propriétaire :
   les détenteurs ne la ferment jamais.
6. **Une trame émise avant que la socket soit PRÊTE est refusée** : pas de file d'attente. Prête =
   accueillie par le serveur, état `connected` ; avant, le serveur authentifie et jetterait la
   trame, donc une requête rejette aussitôt (« pas encore accueilli »). Émettre après
   `await socket.connect()` (il résout à l'accueil), sur `onState("connected")` ou `onIdentity`,
   ou depuis un composant monté sous le fournisseur.
7. **`socket.request("/chemin")` rend `-32601`** : `request` appelle une action RPC par son NOM.
   Une route se lit par `get("/chemin")`, s'écrit par `post`/`put`/`patch`/`delete`.
8. **`get<T>()` hors contrat AFFIRME le type, il ne valide rien** : une réponse mal formée
   traverse l'écran. Valider au bord ce qui n'est pas maîtrisé, ou typer par
   `NodefonySocket.fromContract<C>()`.
9. **Un bouton caché reste appelable** : les rôles de la page sont de l'ergonomie. Protéger la
   route côté serveur (`nodefony-protect-route`).
10. **La socket ne se rétablit plus** après un refus (`1008`, session absente) ou après une heure
    (`4006`, jeton porteur expiré) : fermeture DÉFINITIVE, voulue. Se connecter, puis
    `socket.retryNow()` ; un jeton se renouvelle AVANT son expiration.
11. **La cadence adaptative « perd » des messages** sur un canal d'ÉVÉNEMENTS : elle décime. La
    réserver aux canaux d'ÉTAT où seule la dernière valeur compte.
12. **Un flux SSE qui saute des événements** : accumuler dans `onEvent`, jamais à partir de
    `lastEvent` — un front regroupe ses rendus. Un flux n'est pas partagé : chaque composant ouvre
    le sien, et le ferme au démontage.
13. **Svelte ne s'abonne qu'à la première lecture de `.current` DANS UN EFFET** : une valeur créée
    mais jamais affichée ne reçoit rien. Pour forcer : `$effect(() => nodefonyChannel(canal, h))`.
14. **Vue : la socket dans un `ref()` ou un `reactive()`** est proxifiée — les comparaisons
    d'identité cassent plus tard. La garder hors de l'état réactif (le plugin la fournit déjà).
15. **Les erreurs de la page n'arrivent pas au journal du pod** : le serveur n'a pas ouvert le canal
    (`realtime.clientLogs.enabled`, fermé par défaut), ou la page est anonyme (le canal exige une
    session). Aucune erreur dans la page dans les deux cas.
16. **Des octets arrivent en `{ "$bytes": "…" }`** : la socket parle texte. Offrir
    `codec: CBOR_FRAME_CODEC` à la PREMIÈRE création de la socket — détail → `nodefony-add-realtime-binary`.

## 7. Prouver que c'est fait

1. **`npm run typecheck`** de l'application : le front y est compilé avec le serveur. Le bundler
   du front ne vérifie QUE la syntaxe, pas les types.
2. **Chaque import vise une entrée de `exports`** (§ 2) et un nom que son `.d.ts` déclare.
3. **Une liaison qui ne fuit pas** : monter puis démonter le composant ; le journal des trames de
   la socket (`socket.frameLog`, allumé en développement) montre un `subscribe` puis un
   `unsubscribe` du canal. Un abonnement qui fuit ne se voit pas à l'écran — seulement là.
4. **Un test sans navigateur** : `new NodefonySocket(options, fabrique)` accepte une fabrique de
   transport en second argument ; un transport factice rejoue les trames du serveur. Hors
   navigateur, l'adresse doit être ABSOLUE.
5. **L'écran** : `nodefony-browser` — console, requêtes réelles, socket, contrastes calculés.
   Jamais « ça s'affiche chez moi » sans l'avoir regardé.
6. **L'état de la socket en mots**, pour un rapport ou un diagnostic : `describeSocket(socketSnapshot(socket))`
   — les mêmes lignes que la console du navigateur, sans en recopier les libellés.
