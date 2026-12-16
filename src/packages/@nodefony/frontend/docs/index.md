---
title: "@nodefony/frontend — le builder d'interfaces"
navTitle: "@nodefony/frontend"
lang: fr
module: "@nodefony/frontend"
topic: frontend
section: "Interface"
audience: [developer, devops]
tags:
  [frontend, vite, hmr, react, vue, angular, build, bundle, manifest, csp, cdn]
version: "doc"
status: stable
updated: 2026-10-03
source: "src/packages/@nodefony/frontend/docs/index.md"
coverageModule: frontend
---

# @nodefony/frontend — le builder d'interfaces

> Le module qui donne une **interface** à ton application. Il pilote [Vite](https://vite.dev) pour
> transformer ton code React, Vue ou Angular en quelque chose que le navigateur comprend, avec
> rechargement à chaud pendant que tu développes et bundles optimisés en production. Sa particularité
> tient en deux décisions : **Vite tourne dans un processus séparé** (compiler ne ralentit jamais ton
> serveur) et **c'est Nodefony qui rend la page HTML**, pas Vite — ta page reste une page du framework,
> avec sa session, son pare-feu et son nonce de sécurité.

📍 [Documentation](../../../../../docs/index.md) › **@nodefony/frontend**

## 🧠 Le modèle mental — deux serveurs, un seul site

Le réflexe habituel est de croire qu'un projet front et un projet back sont deux applications. Ici,
il n'y en a qu'une : ton module Nodefony **déclare** son interface, et le module frontend s'occupe du
reste. Concrètement, deux serveurs tournent en développement, mais le navigateur n'en voit qu'**un**.

```mermaid
flowchart TD
  BR["Navigateur"] -->|1 · GET /shop| NF["Nodefony · 5152<br/>route → contrôleur → HTML"]
  NF -->|2 · HTML + balises script relatives| BR
  BR -->|3 · /_vite/… modules, styles, HMR| NF
  NF -->|relais sur la boucle locale| VITE["Vite · 127.0.0.1:5173<br/>dans son hôte"]
  BR -->|4 · fetch /shop/api| NF
  NF -.->|lance et arrête<br/>l'hôte| VITE
```

Lis le schéma comme une visite : la **page** vient de Nodefony (1-2) ; les **modules JavaScript**,
les styles et le socket du rechargement à chaud passent eux aussi par Nodefony, sous le chemin
réservé `/_vite/<famille>/`, que le [proxy inverse](../../http/docs/reverse-proxy.md) relaie à Vite
(3) ; et les **appels d'API** arrivent à Nodefony comme n'importe quelle requête (4). Vite reste sur
la boucle locale, le navigateur ne le joint jamais : **une seule origine, un seul certificat**. C'est
ce qui permet d'ouvrir l'application depuis un téléphone ou un conteneur en HTTPS — voir
[Hors de la boucle locale](#-hors-de-la-boucle-locale--téléphone-conteneur-réseau). En production,
Vite disparaît : les assets sont pré-construits et servis en fichiers statiques.

## 📖 Lexique

| Terme               | Sens                                                                                                     |
| ------------------- | -------------------------------------------------------------------------------------------------------- |
| Vite                | L'outil qui transpile et sert le code front. Serveur de développement en dev, compilateur en production. |
| HMR                 | _Hot Module Replacement_ : ta modification apparaît dans le navigateur sans recharger la page.           |
| Entrée (_entry_)    | Le point de départ d'une interface (`main.tsx`). Un module = une entrée = un bundle.                     |
| Bundle              | Le résultat compilé d'une entrée : un fichier JS (plus ses morceaux) que le navigateur charge.           |
| Preset              | La recette d'un framework UI (React, Vue, Angular) : quel greffon Vite, quelles extensions.              |
| Famille d'isolation | Groupe d'entrées qui partagent **un** processus Vite. Angular a la sienne.                               |
| Superviseur         | L'objet qui lance, surveille, relance et arrête l'hôte de Vite.                                          |
| Hôte                | Le processus Node qui fait tourner Vite par son API et rapporte son état au superviseur.                 |
| Manifeste           | `manifest.json` produit par le build : la carte « fichier source → fichier compilé empreinté ».          |
| Empreinte           | Le hachage dans le nom d'un fichier compilé (`main-a1b2c3.js`) — permet un cache navigateur permanent.   |
| `publicPath`        | Le préfixe d'URL sous lequel les assets d'un bundle sont servis (`/_assets/shop/`).                      |
| Repli SPA           | Le comportement d'un serveur front : toute URL inconnue rend `index.html`. Source du piège n°1.          |
| CSP                 | _Content Security Policy_ : l'en-tête qui liste les origines de scripts autorisées par le navigateur.    |
| Nonce               | Jeton à usage unique posé sur un `<script>` pour l'autoriser malgré une CSP stricte.                     |
| CDN                 | _Content Delivery Network_ : un réseau de serveurs de proximité qui sert les assets à la place du tien.  |
| Préambule React     | Petit script que React Fast Refresh exige dans le `<head>` avant tout module React.                      |
| `/@fs/`             | Le préfixe par lequel Vite sert un fichier par son **chemin absolu** sur le disque.                      |
| Molette `ui`        | Le réglage d'un module distribué : servir son interface via Vite ou via des assets pré-construits.       |

## Qu'est-ce que c'est ?

Un navigateur ne sait lire ni du TSX, ni un composant Vue, ni un décorateur Angular. Il faut un
**atelier de transformation** entre ton code et lui : c'est ce qu'on appelle un builder front.
Historiquement cet atelier était lent — chaque sauvegarde reconstruisait tout le projet. Vite a
renversé le modèle : il ne compile **que le fichier demandé**, à la demande, et pousse les
modifications à chaud dans la page ouverte.

`@nodefony/frontend` n'est pas une réimplémentation de cet atelier : c'est **le chef d'orchestre** qui
le branche sur ton application — qui compile, qui rend la page, comment le front parle au back, et ce
qui remplace Vite une fois en production.

### La vision Nodefony — ce que ce module fait différemment

**Vite tourne dans un processus à part, piloté par son API.** Chaque famille a son **hôte** : un
petit processus Node qui démarre Vite par `createServer`, puis rapporte au superviseur qu'il est prêt
et sur quel port (`createViteHostService()`, `viteHost.ts#createViteHostService`). La conséquence est
concrète : compiler dix mille modules ne coûte **rien** à la latence de tes requêtes, et un plantage
de Vite ne tue pas ton serveur — l'hôte meurt seul, et le superviseur le relance. Rien n'est deviné en
lisant ce que Vite écrit : une version de Vite qui reformule ses messages ne casse rien.

**C'est Nodefony qui sert le HTML.** Beaucoup de piles séparent un serveur front (qui rend la page) et
un serveur d'API (qui rend le JSON). Ici, la page d'entrée reste une route de ton contrôleur :
elle traverse le pare-feu, connaît la session, reçoit son nonce CSP. Le module se contente d'y
**injecter les bonnes balises** (`TemplateHelper.renderDevTags()`, `TemplateHelper.ts#TemplateHelper.renderDevTags`).

**Un seul Vite pour N modules.** Trois modules à interface ne lancent pas trois serveurs Vite : leurs
entrées sont agrégées dans une seule instance multi-entrées. La seule exception est documentée et
justifiée — Angular a son propre Vite, pour que son compilateur (2,5 s au démarrage) ne retarde pas les autres, et Vue
le sien quand le vite installé injecterait le rafraîchissement React dans ses composants
(`isolationGroup()`, `isolationGroups.ts#isolationGroup`).

**Le module ne dépend ni de `@nodefony/http` ni de `@nodefony/framework`.** Tout ce dont il a besoin
d'eux (le serveur statique, le pare-feu, les certificats, le port réellement écouté) est résolu **par
nom** dans le conteneur. C'est ce qui le garde en bout de chaîne, sans cycle de dépendances.

## 🧭 Par où commencer

Quatre parcours selon ce que tu viens faire. L'ordre à l'intérieur de chacun n'est pas décoratif :
chaque étape suppose la précédente.

**Je branche une interface sur mon module** — le chemin le plus court vers une page qui vit.

1. [Démarrage rapide](#-démarrage-rapide) — un module, une entrée, une page. Copie-colle, ça marche.
2. [`registerEntry`](#registerentry--la-déclaration-dune-interface) — les sept champs de la
   déclaration, et lesquels comptent vraiment.
3. [Le relais `/_vite/`](#le-relais--une-origine-pour-tout) — pourquoi la page, ses modules et
   son socket partagent une seule origine, et ce que ça t'épargne.
4. [Pièges](#-pièges) — les symptômes qu'on rencontre dans l'ordre où on les rencontre.

**Je pars en production** — ce qui change quand Vite n'est plus là.

1. [Les deux modes de livraison](#-les-deux-modes-de-livraison-de-linterface) — comprendre ce qui
   remplace Vite, et qui décide.
2. [Construire pour la production](#construire-pour-la-production--frontendbuild) — la commande, le
   cache de fraîcheur, le code de sortie.
3. [`publicPath` et `assetBaseUrl`](#publicpath-et-assetbaseurl--où-vivent-les-assets) — où atterrissent
   les fichiers, et comment basculer vers un CDN sans toucher au code.
4. [Configuration](#-configuration) — ce qui n'a plus d'effet une fois hors développement.

**Je supervise ou je débugge.**

1. [Observabilité](#-observabilité--studio-et-cli) — l'état réel du superviseur, en ligne de commande
   et dans Studio.
2. [Architecture interne](#-architecture-interne) — ce qui se passe entre le démarrage du
   kernel et le premier `<script>`.
3. [Résilience](#résilience--ce-qui-se-passe-quand-vite-tombe) — relance automatique, ports occupés,
   preuve de vie.

## 🗂️ Ce que le module apporte

Le tableau pour situer en cinq secondes ; les fiches en dessous pour savoir quoi lire.

| Brique                                                                    | Ce qu'elle résout                                   | Tu en as besoin quand…               |
| ------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------ |
| [`registerEntry`](#registerentry--la-déclaration-dune-interface)          | déclarer qu'un module a une interface               | toujours — c'est le point de contact |
| [Le relais `/_vite/`](#le-relais--une-origine-pour-tout)                  | une origine pour la page, les modules et le socket  | toujours en dev — rien à déclarer    |
| [Presets](#-extension)                                                    | brancher React, Vue, Angular ou du TypeScript nu    | tu choisis ton framework UI          |
| [Familles d'isolation](#familles-disolation--pourquoi-angular-a-son-vite) | faire cohabiter plusieurs frameworks                | tu mélanges Angular avec autre chose |
| [Rendu des balises](#rendu--des-balises-ou-un-document-complet)           | injecter le front dans une page servie par Nodefony | tu écris le contrôleur de la page    |
| [Modes de livraison](#-les-deux-modes-de-livraison-de-linterface)         | Vite en dev, assets pré-construits ailleurs         | tu déploies, ou tu publies un module |
| [Build de production](#construire-pour-la-production--frontendbuild)      | compiler, empreinter, produire le manifeste         | tu prépares une image ou un paquet   |
| [Résilience](#résilience--ce-qui-se-passe-quand-vite-tombe)               | survivre à un crash, un port occupé, un gel         | ton poste n'est pas un labo aseptisé |

```nodefony-cards
[
  { "icon": "📝", "title": "registerEntry", "href": "#registerentry--la-déclaration-dune-interface",
    "desc": "Le point de contact unique du module. Un module l'appelle dans son onKernelBoot et dit deux choses : quel framework et quel fichier d'entrée. Tout le reste a un défaut sensé.",
    "meta": "la seule API que la plupart des applications toucheront jamais" },
  { "icon": "🔀", "title": "Relais /_vite/", "href": "#le-relais--une-origine-pour-tout",
    "desc": "En développement, Nodefony relaie à Vite tout ce qui passe sous /_vite/<famille>/ — modules, styles, images, socket du rechargement à chaud. Une origine, un certificat : pas de contenu mixte ni de CORS, et la page s'ouvre en HTTPS depuis un téléphone ou un conteneur.",
    "meta": "rien à déclarer — c'est ce qui rend le HTTPS de dev simple" },
  { "icon": "🎨", "title": "Presets", "href": "#-extension",
    "desc": "Cinq recettes prêtes — React, Vue, Angular, Svelte, vanilla : quel greffon Vite charger, quelles dépendances pré-empaqueter, quelles extensions reconnaître. Les greffons sont chargés paresseusement : tu ne paies pas React si tu fais du Vue.",
    "meta": "tu choisis ton framework UI, ou tu en ajoutes un" },
  { "icon": "🧱", "title": "Familles d'isolation", "href": "#familles-disolation--pourquoi-angular-a-son-vite",
    "desc": "React, Svelte, vanilla et — quand le vite installé le permet — Vue partagent une instance Vite. Angular a la sienne, sur son propre bloc de ports : son compilateur met 2,5 s à rendre l'instance prête, qu'il ferait attendre aux autres pages.",
    "meta": "tu mélanges Angular avec autre chose" },
  { "icon": "🖼️", "title": "Rendu des balises", "href": "#rendu--des-balises-ou-un-document-complet",
    "desc": "Deux portes d'entrée pour la même source : renderTags (tu écris ta page, on injecte les balises) et renderDocument (tu écris ton index.html, on l'injecte dedans). Plus les helpers de vue disponibles dans tes templates Eta.",
    "meta": "tu écris le contrôleur de la page" },
  { "icon": "🚚", "title": "Modes de livraison", "href": "#-les-deux-modes-de-livraison-de-linterface",
    "desc": "D'où viennent les fichiers JavaScript que charge le navigateur : Vite pendant que tu développes, assets pré-construits en production — et dans tout module installé depuis npm, qui ne doit exiger ni Vite ni compilation.",
    "meta": "à lire avant tout déploiement, et avant de publier un module" },
  { "icon": "📦", "title": "Build de production", "href": "#construire-pour-la-production--frontendbuild",
    "desc": "La commande qui compile, empreinte et produit le manifeste — entrée par entrée. Idempotente (une entrée plus fraîche que ses sources est ignorée) et tolérante : un bundle en échec n'arrête pas les autres, mais fait sortir en erreur.",
    "meta": "tu prépares une image ou un paquet" },
  { "icon": "🛟", "title": "Résilience", "href": "#résilience--ce-qui-se-passe-quand-vite-tombe",
    "desc": "Port occupé, plantage, gel, Ctrl+C, arrêt du kernel : ce que fait le superviseur dans chaque cas, et pourquoi un Ctrl+C ne doit surtout pas compter comme un plantage.",
    "meta": "ton poste n'est pas un labo aseptisé" }
]
```

## 🚀 Démarrage rapide

Vu depuis une application créée par `nodefony create app`. Trois fichiers, et une interface React qui
se recharge à chaud.

### 1. Charger le module — l'ordre compte

`@nodefony/frontend` doit être chargé **avant** les modules qui déclarent une interface : leur
`onKernelBoot()` résout le service `frontend` dans le conteneur, il doit donc déjà exister.

```ts
// nodefony.config.ts — l'orchestrateur de l'application
export default defineConfig(() => ({
  modules: [
    "@nodefony/http",
    "@nodefony/framework",
    // Le builder AVANT ses consommateurs : les modules à interface résolvent le
    // service `frontend` dans leur onKernelBoot() — il doit déjà être enregistré.
    use("@nodefony/frontend", {
      // Tout est optionnel. Rien à régler pour le HTTPS : les modules passent
      // par l'origine de la page, donc par le certificat de Nodefony.
      viteEnv: { VITE_API_BASE: "/shop/api" },
    }),
    "shop",
  ],
}));
```

### 2. Déclarer l'interface du module

Un module devient « à interface » en appelant `registerEntry` au démarrage. Le contrôleur, lui, rend
la page : il demande au service le **document complet**, construit à partir de l'`index.html` que tu
as écrit dans `frontend/`.

```ts
// src/modules/shop/index.ts — le module et son contrôleur, réunis pour l'exemple
import { Kernel, Module } from "nodefony";
import { Controller, Get, controller, controllers } from "@nodefony/framework";
import type { ContextType } from "@nodefony/http";
import type { FrontendService } from "@nodefony/frontend";

@controller("/shop")
class ShopController extends Controller {
  constructor(context: ContextType) {
    super("shop", context);
  }

  /** La page d'entrée : rendue par Nodefony, ses modules servis par Vite. */
  @Get("/")
  page() {
    this.setContextHtml();
    const frontend = this.get<FrontendService>("frontend");
    // `renderDocument` lit frontend/index.html et y injecte les balises. Le nonce
    // de la requête est propagé aux <script> → la CSP stricte reste satisfaite.
    const html =
      frontend?.renderDocument("shop", this.context?.cspNonce) ??
      "<!-- @nodefony/frontend indisponible -->";
    return this.render(html);
  }

  /** L'API que l'interface appellera — sur l'origine de la page, sans proxy. */
  @Get("/api/products")
  products() {
    return this.renderJson([{ id: "1", label: "Cordage 12mm" }]);
  }
}

@controllers([ShopController])
class Shop extends Module {
  constructor(kernel: Kernel) {
    super("shop", kernel, import.meta.url, {});
  }

  /**
   * Déclare l'interface AVANT `onKernelReady` : le superviseur Vite démarre avec
   * les entrées connues à ce moment-là. Enregistrer plus tard = entrée ignorée.
   */
  override async onKernelBoot(): Promise<this> {
    const frontend = this.kernel?.container?.get("frontend") as
      FrontendService | undefined;
    if (!frontend) {
      this.log("@nodefony/frontend absent — chargé après ce module ?", "ERROR");
      return this;
    }
    frontend.registerEntry(this, {
      type: "react19",
      entry: "./frontend/src/main.tsx",
    });
    return this;
  }
}

export default Shop;
```

### 3. Poser les fichiers front

Le module attend une racine front (défaut `./frontend`) contenant un `index.html` et ton point
d'entrée. Ton `index.html` est **le tien** : mets-y tes polices, tes méta, tes scripts externes.

```html
<!-- src/modules/shop/frontend/index.html -->
<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8" />
    <title>Boutique</title>
    <!--nodefony:frontend-->
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

Le marqueur `<!--nodefony:frontend-->` indique **où** injecter les balises ; sans lui, elles sont
posées avant `</head>`. Le `<script>` d'entrée que tu vois en bas est retiré automatiquement au rendu
(`TemplateHelper.injectIntoHtml()`, `TemplateHelper.ts#TemplateHelper.injectIntoHtml`) : il n'est résolvable que par Vite quand
Vite sert lui-même la page, ce qui n'est pas le cas ici.

### Ce qu'on observe

```bash
# Au démarrage : l'entrée est enregistrée, puis Vite annonce son port réel
# INFO  registered entry: shop (react19) from "shop"
# INFO  vite [default] ready on 127.0.0.1:5173

# La page vient de Nodefony ; ses balises sont RELATIVES, sous /_vite/<famille>/
curl -sk https://localhost:5152/shop | grep -o 'src="[^"]*"'
# src="/_vite/default/@vite/client"
# src="/_vite/default/src/main.tsx"

# Le module est relayé par Nodefony : même origine que la page
curl -sk -o /dev/null -w '%{http_code}\n' https://localhost:5152/_vite/default/@vite/client
# 200

# L'API répond en JSON — le navigateur l'appelle sur la même origine
curl -sk https://localhost:5152/shop/api/products
# [{"id":"1","label":"Cordage 12mm"}]

# L'état du superviseur, en une commande — l'endpoint est INTERNE (boucle locale)
npx nodefony frontend:status
# state    : ready
# endpoint : 127.0.0.1:5173
# entries  : 1
```

> [!TIP]
> Modifie un composant et sauvegarde : la page se met à jour **sans rechargement**. Si tu vois un
> rechargement complet à chaque fois, c'est normal en Angular — son greffon ne fait pas de
> remplacement à chaud, il recharge.

## ⚙️ Configuration

Tout se déclare dans `nodefony.config.ts` via `use("@nodefony/frontend", { … })`. Le schéma Zod
(`frontendConfigSchema`, `config.ts#frontendConfigSchema`) est la **source unique** des défauts : chaque `.default()`
y vit, et nulle part ailleurs. Le builder `defineFrontendConfig()` (`defineModuleConfig.ts#defineFrontendConfig`) valide
et gèle au démarrage ; `frontendConfigJsonSchema()` (`defineModuleConfig.ts#frontendConfigJsonSchema`) expose le tout en
JSON Schema pour l'écran de configuration de Studio.

> [!NOTE]
> Cette configuration concerne le **module** (le serveur Vite, le build). Ce qui décrit **une
> interface** (entrée, racine, préfixe public) n'est pas de la configuration : c'est une déclaration
> faite au démarrage par le module consommateur, via `registerEntry`.

### Le serveur de développement

| Option                   | Type               | Défaut        | Effet                                                                             |
| ------------------------ | ------------------ | ------------- | --------------------------------------------------------------------------------- |
| `devHost`                | `string`           | `"127.0.0.1"` | Adresse d'écoute de Vite. Laisser la boucle locale : Nodefony le relaie.          |
| `devPort`                | `number`           | `5173`        | Port de base, interne. Occupé ⇒ le superviseur essaie les suivants.               |
| `autoStartInDevelopment` | `boolean`          | `true`        | Démarrer Vite au boot en `development`. Ignoré ailleurs.                          |
| `startupTimeoutMs`       | `number`           | `30000`       | Délai pour que Vite soit prêt, replis de port compris, avant l'échec.             |
| `pipeViteLogs`           | `boolean`          | `true`        | Reverser le journal de Vite dans celui de Nodefony.                               |
| `viteEnv`                | `Record<string,…>` | `{}`          | Variables passées au processus Vite ; les clés `VITE_*` atteignent le navigateur. |

> [!NOTE]
> **`https` et `publicOrigin` n'existent plus.** Elles réglaient l'origine par laquelle le
> navigateur joignait Vite ; il ne le joint plus — l'origine et le chiffrement sont ceux de la page.
> Une configuration qui les déclare encore interrompt le démarrage en les nommant : retire-les.

### Le build de production

| Option          | Type      | Défaut            | Effet                                                                      |
| --------------- | --------- | ----------------- | -------------------------------------------------------------------------- |
| `defaultRoot`   | `string`  | `"./frontend"`    | Racine front d'un module (contient `index.html`), si l'entrée ne dit rien. |
| `defaultOutDir` | `string`  | `"./public/dist"` | Dossier de sortie du build, si l'entrée ne dit rien.                       |
| `assetBaseUrl`  | `string`  | `""`              | Base CDN des assets en production. Vide = servis depuis ton origine.       |
| `precompress`   | `boolean` | `true`            | Écrire `<fichier>.br` et `<fichier>.gz` à côté des fichiers compressibles. |

Le build écrit aussi, à côté du manifeste, la liste des fichiers dont le nom porte une empreinte du
contenu (`.vite/nodefony-immutable.json`). La liste vient du bundler lui-même (drapeau `immutable`
de rolldown), jamais d'une supposition sur le nom ou le dossier `assets/`. Elle couvre aussi ce que
bâtissent les Workers (leur code, un `.wasm` qu'ils chargent), que Vite construit dans une passe à
part puis recopie sous un nom fixé. Le serveur statique de
`@nodefony/http` la lit au montage de l'`outDir` : ces fichiers partent avec
`Cache-Control: public, max-age=31536000, immutable`, les autres gardent le cache par défaut. Les
variantes `.br`/`.gz` sont servies selon l'`Accept-Encoding` du navigateur ; rien n'est compressé
pendant la requête. La compression coûte au build : mesuré, environ 0,6 s pour une interface de
300 Kio, 5,5 s pour les 8 Mio du Studio. `precompress: false` quand un proxy ou un CDN compresse déjà.
Basculer `precompress` reconstruit l'interface au build suivant, sans `--force` : le réglage entre
dans l'empreinte du build, comme les versions. `nodefony proxy:generate nginx` lit la même liste et
donne aux fichiers d'un bundle le même cache que le serveur.

Les **Workers** se construisent en module ES (`worker.format: "es"`, posé par le framework au
build comme au développement) : un Worker créé par
`new Worker(new URL("./x.worker.ts", import.meta.url), { type: "module" })` peut faire un `await`
de premier niveau — charger un module WebAssembly, par exemple — et importer dynamiquement. Le
défaut de Vite (`iife`) refuse les deux et fait échouer `frontend:build`. Un Worker classique
(sans `type: "module"`) reste valide tant qu'il n'importe rien ; dès qu'il importe, lui donner
`{ type: "module" }`.

Une interface PRÉ-BÂTIE, livrée dans un paquet npm et bâtie par sa propre config Vite, obtient la
même liste en appelant le greffon exporté, côté bundler :

```ts
import { nodefonyAssetsPlugin } from "@nodefony/frontend";

export default defineConfig({
  build: {
    rolldownOptions: {
      plugins: [nodefonyAssetsPlugin({ precompress: false })],
    },
  },
});
```

### La résilience du superviseur

Sous-section `resilience` (`resilienceSchema`, `config.ts#resilienceSchema`). Tout est optionnel ; les défauts
s'appliquent même si tu omets la section entière.

| Option                        | Défaut  | Effet                                                      |
| ----------------------------- | ------- | ---------------------------------------------------------- |
| `autoRestart`                 | `true`  | Relancer Vite après un plantage inattendu.                 |
| `maxRestarts`                 | `5`     | Plantages en rafale tolérés ; au-delà, `errored`.          |
| `restartBackoffBaseMs`        | `500`   | Base du délai exponentiel entre deux relances.             |
| `restartBackoffMaxMs`         | `8000`  | Plafond de ce délai.                                       |
| `healthCheckIntervalMs`       | `30000` | Période de la preuve de vie. `0` la désactive.             |
| `healthCheckFailureThreshold` | `3`     | Preuves manquées d'affilée avant de relancer Vite.         |
| `healthCheckTimeoutMs`        | `5000`  | Une réponse plus tardive compte comme manquée.             |
| `portRetryAttempts`           | `3`     | Ports essayés en plus du port de base quand il est occupé. |

La **preuve de vie** est un message que le superviseur envoie à l'hôte, qui doit y répondre : une
boucle d'événements gelée — celle de Vite, qui tourne dans l'hôte — ne répond plus. Le compte des
relances revient à zéro dès qu'une preuve de vie arrive à l'heure : seuls les plantages **en
rafale** épuisent `maxRestarts`, jamais cinq plantages espacés sur une journée.

> [!TIP]
> **En intégration continue, mets `autoRestart: false`.** Un Vite qui plante puis se relance en
> boucle fait passer ton pipeline au vert avec une interface morte. Sans relance, l'échec est visible.

## 📱 Hors de la boucle locale — téléphone, conteneur, réseau

Beaucoup d'API du navigateur exigent une page **sécurisée** dès qu'on quitte `localhost` : caméra et
micro (`getUserMedia`), Service Workers, `crypto.subtle`, presse-papiers, WebAuthn. Comme page,
modules et socket partagent une seule origine HTTPS, il suffit que **cette** origine soit joignable —
le reste suit, sans réglage côté Vite.

**Depuis un téléphone ou un autre poste du réseau local.** En développement, l'application n'écoute
que la boucle locale : un autre appareil reçoit une connexion refusée. Dans une application générée
par `nodefony create app`, l'interrupteur `NF_BIND_ALL` l'ouvre à toutes les interfaces :

```bash
# .env (ou en préfixe de la commande)
NF_BIND_ALL=true
```

Ouvre ensuite `https://<IP-de-ta-machine>:5152/` sur l'appareil, et accepte **une** fois le
certificat de développement : page, modules et rechargement à chaud passent par lui. Vite, lui,
reste sur `127.0.0.1` — seul Nodefony est exposé.

> [!WARNING]
> Le serveur de développement expose ses outils d'administration. N'ouvre `NF_BIND_ALL` que sur un
> réseau de confiance ; il est désactivé par défaut pour cette raison. En production, l'écoute est
> déjà sur toutes les interfaces et l'interrupteur ne change rien.

**Depuis un navigateur en conteneur.** Le conteneur joint la machine par `host.docker.internal`, que
le gabarit d'application accepte déjà en développement.

**Si `domainCheck` est actif**, la barrière d'hôte refuse tout nom absent de `trustedHosts` (réponse
`421`), relais `/_vite/` compris : ajoute l'IP ou le nom de l'appareil à `trustedHosts` du module
HTTP. Sans `domainCheck` — le défaut d'une application générée — les routes de l'application
acceptent tout `Host`, mais le relais `/_vite/` garde sa propre barrière (option de montage
`guardHost`, règle `allowedHosts` de Vite) : il sert une adresse IP, `localhost`, un nom en
`*.localhost` ou un nom de `trustedHosts`, et répond `421` à tout autre nom. Un appareil du réseau
local qui charge le front par l'IP de la machine passe donc sans réglage ; par un nom, ajoute ce
nom à `trustedHosts`.

Deux limites viennent des appareils, pas du relais :

- le client cible **ES2022** ; un appareil plus ancien affiche une page blanche — voir
  [la cible du client](../../../../../docs/guides/compatibilite.md#navigateurs--la-cible-du-client) ;
- un appareil qui n'applique pas son exception de certificat aux WebSocket (vu sur une TV) charge la
  page mais pas le rechargement à chaud. En `http://<IP>:5151/`, il passe — sans contexte sécurisé.

## 🔌 Les deux modes de livraison de l'interface

C'est la section à lire avant tout déploiement, et **avant de publier un module** sur npm. La
question qu'elle tranche : d'où viennent les fichiers JavaScript que charge le navigateur ?

**Situation 1 — je développe l'application, les sources sont là.** Vite tourne, chaque sauvegarde se
voit immédiatement. C'est le mode `vite`.

**Situation 2 — je déploie en production.** Les sources sont peut-être là, mais compiler à chaud dans
un conteneur n'a aucun sens : les bundles sont construits une fois, empreintés, servis en fichiers
statiques. C'est le mode `static`.

**Situation 3 — j'installe le module d'un tiers qui embarque une interface d'administration.** Je ne
veux **ni** installer Vite, **ni** compiler l'interface de quelqu'un d'autre. Le paquet npm doit
contenir ses assets déjà construits. C'est encore le mode `static` — et c'est la raison principale de
son existence.

### Qui décide, et comment

Le module qui embarque une interface expose une molette `ui` avec trois positions, résolue au
démarrage par `resolveUiDelivery()` (`prebuiltUi.ts#resolveUiDelivery`, dans `@nodefony/http`) :

| Molette  | Comportement                                                                                                      |
| -------- | ----------------------------------------------------------------------------------------------------------------- |
| `auto`   | Vite **si** `development` **et** service frontend présent **et** sources présentes ; sinon assets pré-construits. |
| `static` | Force les assets pré-construits. Absents ⇒ mode `none` et raison journalisée.                                     |
| `vite`   | Force Vite. Service ou sources absents ⇒ mode `none` et raison journalisée.                                       |

Le mode résolu et **sa raison** sont toujours journalisés — jamais de dégradation silencieuse. Un
mode `none` n'arrête pas le démarrage : le module se signale indisponible, avec une raison
actionnable (« le paquet a-t-il bien construit son interface à la publication ? »).

### Ce que fait chaque mode

| Aspect               | Mode `vite`                                   | Mode `static`                                                       |
| -------------------- | --------------------------------------------- | ------------------------------------------------------------------- |
| D'où viennent les JS | serveur Vite, port dédié                      | dossier `dist/` servi par le serveur statique                       |
| Rechargement à chaud | oui                                           | non                                                                 |
| `registerEntry`      | appelé — le module est visible du superviseur | **jamais appelé** — le module est invisible du superviseur          |
| Dépendance à Vite    | oui (`peerDependency`)                        | **aucune**                                                          |
| Rendu de la page     | `renderDocument` / `renderTags`               | `PrebuiltUi.renderIndex()` (`prebuiltUi.ts#PrebuiltUi.renderIndex`) |
| Nonce CSP            | posé sur chaque balise injectée               | posé par remplacement sur chaque `<script>` de l'index              |

> [!IMPORTANT]
> **Un module en mode `static` n'apparaît pas dans `listEntries()`.** C'est logique une fois le
> mécanisme compris — il n'a jamais appelé `registerEntry` — mais déroutant sur le moment : l'interface
> fonctionne parfaitement alors que le superviseur affirme ne rien connaître d'elle.

### Le cas d'un module distribué

Si tu publies un module avec une interface d'administration, la règle est simple : **construis ton
interface à la publication**, expédie `dist/frontend/` dans le paquet, et laisse la molette sur
`auto`. Chez toi (dépôt, lien local), tu gardes le rechargement à chaud ; chez ton utilisateur,
l'interface fonctionne sans qu'il installe quoi que ce soit. C'est exactement ce que fait
[Studio](../../studio/docs/index.md), premier consommateur du module.

## 🏗️ Architecture interne

### Le trajet du démarrage

```mermaid
sequenceDiagram
  participant K as Kernel
  participant M as Module à interface
  participant S as FrontendService
  participant V as Hôte Vite
  M->>S: onKernelBoot — registerEntry(module, déclaration)
  Note over S: résout root/entryFile/outDir/publicPath<br/>et empile l'entrée
  K->>S: onServersReady (les serveurs écoutent DÉJÀ)
  S->>S: regroupe les entrées par famille + plan de ports
  S->>V: écrit vite.config.generated.mjs s'il a changé, lance l'hôte
  V-->>S: « prêt » + port réel, par le canal ⇒ état ready
  S->>S: monte /_vite/<famille>/ sur le proxy inverse
  S->>S: déclare ses besoins CSP au pare-feu (sans origine)
  Note over S,V: preuve de vie périodique · relance sur plantage
  K->>S: onTerminate
  S->>V: « arrête-toi » par le canal, arbre tué au-delà de 3 s
```

**Pourquoi `onServersReady` et pas `onReady`.** Vite démarre une fois les serveurs Nodefony en
écoute (`FrontendService.init()`, `FrontendService.ts#FrontendService.init`) : rien ne peut lui être relayé avant, le relais `/_vite/` vivant dans leur
pipeline, et le lancer ensuite ne retarde pas l'ouverture des ports — Vite compile pendant que
Nodefony sert déjà.

### Les pièces

| Pièce                   | Rôle                                                               | Ancre                                                                              |
| ----------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `FrontendService`       | l'orchestrateur : entrées, familles, cycle de vie, rendu           | `FrontendService.ts#FrontendService`                                               |
| `ViteProcessSupervisor` | démarre, observe et arrête **un** hôte Vite, par le teneur du cœur | `ViteProcessSupervisor.ts#ViteProcessSupervisor`                                   |
| `viteHost`              | le processus qui pilote Vite par son API et rapporte son état      | `createViteHostService()` (`viteHost.ts#createViteHostService`)                    |
| `ViteConfigGenerator`   | écrit la configuration Vite (fonction pure, testée seule)          | `ViteConfigGenerator.toMjs()` (`ViteConfigGenerator.ts#ViteConfigGenerator.toMjs`) |
| `ViteBuilder`           | construit l'objet de configuration Vite pour le build en processus | `ViteBuilder.buildViteConfig()` (`ViteBuilder.ts#ViteBuilder.buildViteConfig`)     |
| `TemplateHelper`        | produit les balises (dev) ou lit le manifeste (prod)               | `TemplateHelper.ts#TemplateHelper`                                                 |
| `isolationGroups`       | à quelle famille appartient un preset, et sur quel bloc de ports   | `isolationGroup()` (`isolationGroups.ts#isolationGroup`)                           |
| `FrontendAdminApi`      | la vue sûre de l'état, pour Studio                                 | `buildFrontendStatus()` (`FrontendAdminApi.ts#buildFrontendStatus`)                |

### Une configuration Vite écrite, pas passée

Le superviseur **écrit un fichier** `vite.config.generated.mjs` à la racine front, puis l'hôte le
donne à Vite (`configFile`). Ce détour a une raison : Vite ne lit pas sa configuration sur l'entrée standard, et les
greffons sont des objets JavaScript — non sérialisables en JSON. Le fichier généré est donc autonome :
il importe lui-même les greffons dont les presets détectés ont besoin.

**Ne l'édite jamais** : il est régénéré à chaque démarrage — et réécrit seulement si son contenu a
changé, parce que Vite redémarre à toute écriture de sa configuration. Ce qu'il contient de notable :

- une **entrée par bundle** (`input`), d'où le multi-modules dans une seule instance ;
- la `base` sur le **chemin réservé de la famille** (`/_vite/<famille>/`, `devBasePath()`,
  `isolationGroups.ts#devBasePath`) — chaque URL que Vite écrit dans un module retombe ainsi sous le préfixe
  que Nodefony relaie, sur l'origine de la page ;
- `strictPort` : c'est l'hôte qui choisit le port, et le relais vise ce port. Un Vite qui
  glisserait de lui-même servirait ailleurs que là où le relais l'attend ;
- **ni `allowedHosts` ni `cors`** : le relais réécrit `Host` en `127.0.0.1:<port>`, que Vite accepte
  d'office, et aucune requête n'est inter-origines — les deux barrières de Vite restent à leur
  réglage le plus strict ;
- un `server.fs.allow` élargi aux racines de **chaque** entrée — sans quoi deux modules ayant tous
  deux `frontend/src/main.tsx` verraient le second recevoir le fichier du premier ;
- un `resolve.dedupe` sur les paquets du framework UI — deux copies de React dans la même page
  produisent l'énigmatique « Invalid hook call » et une page blanche.

### Le relais — une origine pour tout

Au démarrage de chaque famille, le service monte son chemin réservé sur le
[proxy inverse](../../http/docs/reverse-proxy.md) de `@nodefony/http`
(`FrontendService.mountDevProxy()`, `FrontendService.ts#FrontendService.mountDevProxy`). Toute requête sous `/_vite/<famille>/`
— module, style, image importée, et l'upgrade WebSocket du rechargement à chaud — est alors relayée
à Vite, sur la boucle locale ; la cible est le port **que Vite sert vraiment**
(`TemplateHelper.devTarget()`, `TemplateHelper.ts#TemplateHelper.devTarget`), jamais un port seulement retenu par une
instance tombée, qu'une autre application aurait pu reprendre.

Ce que ça change pour toi :

- **une seule origine** — la page, ses scripts et son socket partagent l'hôte et le port de la page.
  Aucun contenu mixte, aucun CORS, et **un seul certificat** à accepter ;
- **aucune adresse à configurer** — le client Vite déduit l'adresse de son socket de l'URL qui l'a
  chargé, donc de celle que le navigateur a tapée : `localhost`, l'IP du réseau local ou
  `host.docker.internal` fonctionnent sans réglage ;
- **le relais est réservé au développement** — en production, rien n'est monté : `/_vite/…`
  répond 404.

### Familles d'isolation — pourquoi Angular a son Vite

React, Svelte, vanilla et, selon ce qui est installé, Vue cohabitent dans une seule instance.
Angular a la sienne pour une question de **coût**, mesuré (analogjs 3.0.1, Vite 8.4.2, Angular 22.3,
médiane de 5 démarrages d'un hôte neuf) :

| Hôte                | Prêt  | Mémoire à l'état prêt |
| ------------------- | ----- | --------------------- |
| `default` seule     | 1,0 s | 141 Mo                |
| `angular` seule     | 2,5 s | 369 Mo                |
| les deux fusionnées | 3,1 s | 388 Mo                |

Le temps part dans le compilateur Angular, qui bâtit son programme TypeScript au démarrage — pas
dans un réglage du framework : couper le typage des templates ne change pas ce délai (il coûte
~170 ms à la première transformation de la page Angular). Fusionnée, l'instance ferait attendre
ces 2 s de plus à Studio et à React à chaque démarrage à froid de l'hôte, à chaque changement de
son empreinte (montée d'analogjs comprise) et à chaque relance que Vite se fait à lui-même quand
la configuration de la famille change — une entrée ajoutée ou retirée. Isolée, elle démarre en
parallèle, pour le prix d'un second process (~120 Mo). L'hôte Vite survit, lui, aux redémarrages
du serveur : rien de tout cela ne se paie quand seul le code serveur change.

Vue partage l'instance **quand le vite installé le permet**. Le script d'un composant est servi sous
un identifiant qui finit par `.ts` (`Comp.vue?vue&type=script&lang.ts`), et jusqu'à rolldown 1.3
le greffon React y faisait injecter son `$RefreshSig$()`, que rien ne définit hors d'une page
React : le composant ne se montait plus. Ni des extensions différentes ni l'option `exclude` du
greffon React n'y changent rien. Depuis rolldown 1.4 (vite 8.4.2), le défaut ne se manifeste plus.
Comme c'est le vite de **l'application** qui tourne, la décision se lit sur ce qu'elle a installé
(`detectVueSharing()`, `vueSharing.ts#detectVueSharing`) : le vite que charge l'hôte, puis le
rolldown que **ce** vite résout. À partir de 1.4, Vue rejoint `default` ; en deçà, il garde son
Vite, et le démarrage dit pourquoi :

```text
Vue garde son propre process Vite : rolldown 1.3.4 (vite 8.4.1) injecte le rafraîchissement React
dans ses composants — corrigé à partir de rolldown 1.4.0, que porte vite 8.4.2 : monter vite le
rend partageable
```

D'où le regroupement par **famille** (`isolationGroup()`, `isolationGroups.ts#isolationGroup`) : `angular` a
la sienne, `vue` aussi sous un rolldown 1.3, tout le reste partage `default`. Chaque famille obtient un **bloc de ports disjoint**
(`familyPortPlan()`, `isolationGroups.ts#familyPortPlan`) de taille `portRetryAttempts + 1` : ainsi, une instance
qui glisse de port sur conflit ne peut jamais empiéter sur le bloc d'une autre. La famille principale
garde le port habituel (`PRIMARY_FAMILY`, `isolationGroups.ts#PRIMARY_FAMILY`).

**Les familles démarrent indépendamment.** Si Angular échoue, React continue de fonctionner : le
démarrage n'échoue que si **aucune** famille n'a pu démarrer (`FrontendService.startDev()`,
`FrontendService.ts#FrontendService.startDev`).

**La configuration Svelte d'un module est lue, même en famille partagée.** La racine d'une instance
est le dossier front de sa PREMIÈRE entrée (`ViteConfigGenerator.ts#viteDevRoot`) : laissé à
lui-même, le greffon Svelte y chercherait `svelte.config.js` — dans le dossier d'un autre module.
Le preset Svelte lui désigne donc le fichier du module (`configFile`,
`svelte5-vite.ts#svelteConfigFile`), le même que le build lit à la racine de l'entrée. Une famille
ne charge qu'un greffon Svelte, donc qu'une configuration : plusieurs modules Svelte peuvent porter
des `svelte.config.*` identiques ; s'ils diffèrent, le démarrage de la famille échoue sur
`FrontendSvelteConfigConflictError`, qui nomme les deux fichiers — jamais un choix silencieux.

### Résilience — ce qui se passe quand Vite tombe

Le superviseur est écrit pour survivre à un poste de développement réel, où les ports sont occupés et
les processus meurent. Le cycle — lancer, attendre « prêt », relancer, prouver la vie, arrêter — n'est
pas écrit dans ce module : il appartient au **teneur** du cœur (`HostHolder`, `HostHolder.ts#HostHolder`),
le même qui portera demain d'autres services de longue durée.

| Situation                  | Réponse                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Port occupé au lancement   | l'hôte constate le port et prend le suivant, jusqu'à `portRetryAttempts` (`probePort()`, `viteHost.ts#probePort`)                     |
| Vite plante                | l'hôte meurt seul ; relance avec délai exponentiel plafonné                                                                           |
| Vite ne répond plus (gelé) | la preuve de vie reste sans réponse ; après N manques, l'hôte est tué pour être relancé                                               |
| Deux `start()` concurrents | la promesse en cours est partagée — jamais deux processus                                                                             |
| Ctrl+C au terminal         | l'hôte ignore le signal : c'est le serveur qui l'arrête, et l'arrêt n'est jamais lu comme un plantage                                 |
| Arrêt du kernel            | « arrête-toi » par le canal, l'arbre tué au-delà de 3 s, puis la mort attendue (`HostHolder.stop()`, `HostHolder.ts#HostHolder.stop`) |
| Serveur tué net            | l'hôte perd son canal et s'arrête : aucun Vite orphelin ne garde le port                                                              |

Trois choix expliquent des comportements qu'on pourrait croire accidentels :

- **L'hôte rapporte, rien ne se devine.** Lire l'état de Vite dans ce qu'il écrit — une ligne
  `Local: …` pour « prêt », trois formulations de « in use » à démêler pour un port pris — ferait
  dépendre le serveur de libellés qu'une version de Vite peut reformuler sans prévenir. L'hôte appelle
  l'API de Vite et rapporte « prêt » avec le port de la socket (`createViteHostService()`,
  `viteHost.ts#createViteHostService`).
- **Le port se constate avant de démarrer Vite.** Avec `strictPort`, Vite signale un port pris par
  un simple message, sans code d'erreur. L'hôte essaie donc lui-même de se lier au port, et reconnaît
  aussi `EACCES` : c'est la forme que prend, sous Windows, un port réservé par le système.
- **Vite n'écrit pas sur ton écran.** L'hôte lui impose `clearScreen: false` et
  `server.forwardConsole: false` (`viteHostInlineConfig()`, `viteHost.ts#viteHostInlineConfig`) :
  le premier effacerait le terminal, le second déverserait la console du navigateur dans ton journal
  — son défaut change quand Vite croit tourner sous un agent IA.

## 🧰 API publique

Les signatures exactes vivent dans le graphe généré (`jq '.symbols.FrontendService' .ai/symbols.json`)
et dans les types du paquet — jamais recopiées ici, où elles se périmeraient. Ce qui suit montre
**l'usage**.

### `registerEntry` — la déclaration d'une interface

`FrontendService.registerEntry()` (`FrontendService.ts#FrontendService.registerEntry`) est appelée par le module consommateur,
dans son `onKernelBoot()`. Elle résout les chemins relatifs, calcule le préfixe public et renvoie
l'entrée résolue (`IResolvedFrontendEntry`, `IFrontBuilder.ts#IResolvedFrontendEntry`).

| Champ        | Requis | Défaut             | Rôle                                                            |
| ------------ | ------ | ------------------ | --------------------------------------------------------------- |
| `type`       | oui    | —                  | Le preset : `react19`, `vue3`, `angular`, `svelte5`, `vanilla`. |
| `entry`      | oui    | —                  | Le fichier d'entrée, relatif à la racine du module.             |
| `root`       | non    | `./frontend`       | La racine front (celle qui contient `index.html`).              |
| `outDir`     | non    | `./public/dist`    | Où le build écrit ce bundle.                                    |
| `name`       | non    | nom du module      | Nom logique du bundle — c'est la clé de `renderTags(...)`.      |
| `publicPath` | non    | `/_assets/<name>/` | Préfixe d'URL des assets en production.                         |

```ts ignore
frontend.registerEntry(this, {
  type: "vue3",
  entry: "./frontend/src/main.ts",
  name: "admin", // → renderTags("admin"), assets sous /_assets/admin/
});
```

> [!NOTE]
> **`entry` est relatif au module, `root` à la racine front.** Le service stocke l'entrée relative à
> `root` pour que l'URL servie par Vite et la clé du manifeste soient cohérentes par construction.
> C'est la source d'une confusion fréquente quand on lit les chemins dans les journaux.

### Rendu — des balises ou un document complet

Deux portes, une seule source. La différence tient à qui écrit la coquille HTML.

```ts ignore
// Porte 1 — tu écris la page, on injecte les balises
const tags = frontend.renderTags("shop", context.cspNonce);

// Porte 2 — tu écris frontend/index.html, on injecte dedans (recommandé)
const html = frontend.renderDocument("shop", context.cspNonce);
```

`renderDocument` (`FrontendService.ts#FrontendService.renderDocument`) lit l'`index.html` **de ton module**, retire le `<script>`
d'entrée source, injecte les balises au marqueur (ou avant `</head>`), et renvoie le document.
Pas d'`index.html` ? Une coquille minimale est générée. En production, l'index est mis en cache ; en
développement il est relu à chaque appel, pour que tes modifications de la coquille apparaissent.

Ce qui est injecté en développement (`TemplateHelper.renderDevTags()`, `TemplateHelper.ts#TemplateHelper.renderDevTags`) :

1. le **préambule React Fast Refresh** pour les entrées `react19` — sans lui, `@vitejs/plugin-react`
   refuse de démarrer ;
2. le client Vite (`@vite/client`) qui ouvre la connexion de rechargement à chaud ;
3. ton entrée, à l'URL même que Vite donne à ses imports (`TemplateHelper.ts#devEntryUrl`) :
   relative à la racine Vite (`/src/main.tsx`) quand elle est dessous, par son **chemin absolu**
   (`/@fs/…`) sinon — deux modules ont ainsi chacun leur `frontend/src/main.tsx` sans collision,
   et aucun module n'existe sous deux URL (deux instances d'un singleton) ;
4. un pont qui relaie les événements de rechargement vers la barre de débogage, **sans ouvrir de
   seconde connexion** (`hmrBridgeTag()`, `TemplateHelper.ts#TemplateHelper.hmrBridgeTag`) ;
5. la barre de débogage elle-même, résolue une fois et servie via Vite (`debugBarTag()`,
   `TemplateHelper.ts#TemplateHelper.debugBarTag`).

Quand Vite n'est pas prêt, le rendu ne lève **jamais** : il renvoie un commentaire HTML disant
l'état. Une page dégradée reste une page.

### Une route profonde, et la touche F5

Ton application monopage navigue côté navigateur : `/commandes/42` n'est qu'un état de l'écran. Mais
au premier chargement — un lien partagé, un F5 —, c'est le **serveur** qui reçoit ce chemin, et sans
route qui rende la page il répond 404. Le contrôleur de la page doit donc servir aussi les chemins
profonds, par une route de **repli** :

```ts ignore
// Dans le contrôleur qui rend la page (AppController d'une application générée)
@route("route-app-commandes", {
  path: "/commandes/*",
  method: "GET",
  fallback: true,
})
renderDeep(): unknown {
  return this.renderApp();
}
```

`fallback: true` range la route **après toutes les autres** (`Route.ts#RouteOptions.fallback`) : une
route d'API de même forme, déclarée par n'importe quel module, garde la priorité — voir
[l'ordre de résolution](../../framework/docs/routing.md#-ordre-de-résolution--trois-situations).
Deux détails : `/commandes/*` n'attrape pas `/commandes` lui-même (la barre oblique est requise),
qui demande sa propre route ; et un repli à la **racine** (`/*`) transformerait toute faute de
frappe — une URL d'API, un fichier absent — en page HTML servie en 200. Borne le repli aux
préfixes de ton application.

### Les helpers de vue

Si tu rends une vue Eta plutôt qu'une chaîne, trois helpers sont déjà dans tes variables locales
(`Controller.withFrontendLocals()`, `Controller.ts#Controller.withFrontendLocals`) — inspirés des helpers d'assets de Symfony :

```html
<%~ frontendDocument("shop") %>
<!-- le document complet -->
<%~ frontendTags("shop") %>
<!-- juste les balises -->
<img src="<%= asset('/img/logo.png') %>" />
<!-- URL CDN si configurée -->
```

Le service `frontend` y est résolu **par nom** : le module `framework` ne dépend pas de
`@nodefony/frontend`, et une application sans interface n'a simplement pas ces helpers.

### Construire pour la production — `frontend:build`

```bash
npx nodefony frontend:build          # construit ce qui a changé
npx nodefony frontend:build --force  # reconstruit tout
```

Dans une application générée par `nodefony create app`, tu n'as pas à y penser :
**`npm run build` construit l'application entière** — le backend (rolldown) puis le front (il
chaîne `nodefony frontend:build`). Un seul geste avant `npm start` ou dans un pipeline.

`FrontendService.build()` (`FrontendService.ts#FrontendService.build`) appelle Vite **entrée par entrée**, et non une
fois pour toutes. Ce n'est pas un détail : chaque bundle a sa racine, son dossier de sortie, sa base
et son manifeste — c'est ce qui rend le multi-modules possible et ce qui isole Angular.

Quatre comportements à connaître :

- **Idempotent.** Une entrée est ignorée quand son manifeste est plus récent que ses sources
  ET que les versions de ce qui construit le bundle n'ont pas bougé depuis ce build
  (`buildFingerprint.ts#judgeBuildFreshness`). Ces versions sont celles du cœur, de
  `@nodefony/frontend`, de `vite` et des paquets déclarés par l'application. Elles sont
  écrites au build dans `.vite/nodefony-build.json`, à côté du manifeste. Le scan des
  sources est borné au dossier front et saute `node_modules`.
  Après une montée du framework, l'entrée est donc reconstruite, et la commande dit
  pourquoi (« framework passé de 10.0.2 à 10.0.3 »). Relancer un déploiement sans
  changement ne recompile rien.
- **Les échecs sont collectés, pas propagés.** Un bundle en échec n'arrête pas les autres ; la
  commande passe le code de sortie à `1` s'il en reste un — de quoi casser un pipeline sans masquer
  les autres résultats.
- **Le résultat est un bilan** : construits / ignorés / en échec, journalisé et renvoyé.
- **Un démarrage en production sans build se répare — ou se dénonce.** `setupProd()`
  (`FrontendService.ts#FrontendService.setupProd`) vérifie le manifeste de chaque entrée AVANT de monter les statics.
  Manifeste absent et Vite installé (poste de développement, devDependencies présentes) : le build
  tourne **une fois au démarrage**, annoncé en WARNING — fini l'écran blanc après un
  `nodefony production --detach` lancé trop tôt. Manifeste absent et Vite introuvable (image de
  production sans devDependencies) : impossible de compiler ici — le démarrage continue (l'API
  sert) mais une ERROR nomme l'entrée, le manifeste attendu et le geste (`npm run build` à
  l'image). Jamais de page blanche muette.

### Les commandes

| Commande                        | Rôle                                                                    |
| ------------------------------- | ----------------------------------------------------------------------- |
| `nodefony frontend:build [-f]`  | Construit les bundles de production. `-f` ignore le cache de fraîcheur. |
| `nodefony frontend:dev`         | Démarre le serveur Vite manuellement (si le démarrage auto est coupé).  |
| `nodefony frontend:status [-j]` | État du superviseur : état, point d'écoute, pid, entrées. `-j` en JSON. |

### `publicPath` et `assetBaseUrl` — où vivent les assets

`publicPath` est le **concept pivot** de la production : la même valeur sert simultanément de `base`
Vite au build, de préfixe de montage pour le serveur statique, et de préfixe des URLs émises dans la
page. Les trois restent alignés par construction — impossible d'en changer un seul et de casser les
deux autres.

Défaut : `/_assets/<name>/`, normalisé avec ses barres obliques
(`normalizePublicPath()`, `FrontendService.ts#normalizePublicPath`). Chaque bundle a donc son espace, sans collision
entre modules.

`assetBaseUrl` ajoute une couche : la base d'un CDN. Renseignée, elle préfixe la `base` du build et
les URLs de la page, **sans toucher au montage statique** (qui reste relatif à ton origine). Basculer
vers un CDN est donc un changement de configuration, pas de code :

```ts ignore
use("@nodefony/frontend", { assetBaseUrl: "https://cdn.example.com" });
// → <script src="https://cdn.example.com/_assets/shop/main-a1b2c3.js">
```

En production, `setupProd()` (`FrontendService.ts#FrontendService.setupProd`) monte chaque dossier de sortie sur son
`publicPath` via le serveur statique — résolu **par nom**, jamais par import, pour ne pas créer de
cycle. Si ce service est absent (proxy frontal, CDN devant), un avertissement le dit et rien n'est
monté : c'est un déploiement valide, pas une panne.

### Ce qui est servi en production

`renderProdTags()` (`TemplateHelper.ts#TemplateHelper.renderProdTags`) lit `manifest.json` — la carte produite par Vite — et
émet, dans cet ordre : les feuilles de style d'abord (pour éviter le flash de contenu non stylé), les
préchargements des morceaux partagés, puis le script d'entrée. Le manifeste est lu **une fois par
dossier de sortie** et mis en cache : aucune lecture disque par requête. Le CSS est collecté
récursivement à travers les imports (`collectCss()`, `TemplateHelper.ts#TemplateHelper.collectCss`), sans quoi le style
d'un morceau partagé manquerait sur certaines pages.

Manifeste absent ? Un commentaire HTML le dit, avec la commande à lancer. Pas d'exception, pas de
page blanche muette.

## 🧩 Extension

**Ajouter un framework UI** revient à écrire un preset (`IFrontPreset`, `IFrontPreset.ts#IFrontPreset`) : son
identifiant, ses extensions, ses dépendances à pré-empaqueter et à dédupliquer, et la DESCRIPTION de
ses greffons Vite (`vitePlugins`) : pour chacun, le paquet, l'export à appeler et ses options, en
données JSON (`IVitePluginSpec`, `IFrontPreset.ts#IVitePluginSpec`). Les cinq presets fournis sont les modèles à copier — React (`react19-vite.ts#react19Preset`),
Vue (`vue3-vite.ts#vue3Preset`), Angular (`angular-vite.ts#angularPreset`), Svelte (`svelte5-vite.ts#svelte5Preset`),
vanilla (`vanilla-vite.ts#vanillaPreset`). Tous
importent leur greffon **paresseusement** : un preset non utilisé ne coûte ni installation, ni
chargement.

Deux points d'attention avant de se lancer :

- la description est la **seule** expression des greffons : le build en processus la charge
  (`ViteBuilder`) et le générateur l'écrit dans la configuration du **serveur de développement**
  (`ViteConfigGenerator.toMjs()`, `ViteConfigGenerator.ts#ViteConfigGenerator.toMjs`), tous deux par
  `composePresets` (`compose.ts#composePresets`). Une option ajoutée au preset vaut donc pour les
  deux. Un preset qui ne fournit que l'ancienne `buildPlugins()` (dépréciée) se construit encore,
  mais le serveur de développement le refuse en le nommant
  (`FrontendPresetNotDescribedError`, `FrontendError.ts#FrontendPresetNotDescribedError`) ;
- si le nouveau framework transforme des fichiers qui ne lui appartiennent pas, il lui faut sa propre
  famille d'isolation — c'est la leçon d'Angular.

**Remplacer le superviseur** est prévu par le contrat `IViteSupervisor` (`IViteSupervisor.ts#IViteSupervisor`) :
`start`, `stop`, `status`. C'est le seul point d'isolement entre « Vite dans un processus séparé » et
toute autre stratégie.

## 🔐 Sécurité — la CSP, sans trou et sans bricolage

Une politique de sécurité du contenu stricte bloque, par construction, les scripts venus d'une autre
origine. Grâce au relais, il n'y en a pas : en développement comme en production, modules, styles et
socket viennent de l'origine de la page. La politique n'a donc **aucune origine à autoriser** —
`'self'` suffit.

Le développement a pourtant deux besoins que la politique stricte refuse. Plutôt que de l'affaiblir,
le service les **compose** : une fois Vite prêt, il déclare son fragment au pare-feu
(`#registerCsp()`, `FrontendService.ts#FrontendService.#registerCsp`), qui émet **un seul** en-tête, fragment fusionné et
nonce par requête. À l'arrêt, le fragment est retiré et la politique redevient stricte.

Le fragment (`#viteCspFragment()`, `FrontendService.ts#FrontendService.#viteCspFragment`) mérite deux explications, parce
qu'elles piègent tout le monde :

- **`'self'` est répété dans chaque directive.** `connect-src`, `style-src`, `img-src` et `font-src`
  n'héritent **pas** de `default-src` : les omettre bloquerait tes propres appels, styles, images et
  polices.
- **`'unsafe-eval'` est nécessaire en développement** pour React Fast Refresh, que le nonce ne couvre
  pas. En revanche `'unsafe-inline'` n'est **pas** accordé aux scripts : le préambule injecté porte un
  nonce.

Aucune origine n'y figure : le fragment est le même quel que soit le nom par lequel on ouvre la page
— `localhost`, une IP du réseau local, un nom de conteneur.

> [!IMPORTANT]
> **Ce fragment n'existe qu'en développement.** En production le superviseur ne démarre pas, donc rien
> n'est déclaré : la politique reste stricte et même origine. Il n'y a pas de mode où `'unsafe-eval'`
> fuirait jusqu'à un déploiement.

Deux garde-fous complètent le tableau : le producteur de données pour Studio expose une vue **sans
chemins de fichiers absolus** (`IViteInstanceView`, `FrontendAdminApi.ts#IViteInstanceView`), et le serveur de
développement n'autorise l'accès disque qu'aux racines explicitement listées.

## ⚡ Performance et mémoire

**Le coût par requête est nul, par construction.** Compiler se passe dans un autre processus : ni la
boucle d'événements, ni la mémoire de ton serveur ne voient passer une transformation de module.
C'est la raison d'être de l'hôte, un processus à part — mesurée au moment du choix, et la raison pour
laquelle les fils d'exécution (`worker_threads`) ont été essayés puis écartés : la sérialisation des
journaux annulait le bénéfice.

Sur le chemin chaud du rendu, trois précautions :

- le **manifeste** est lu une fois par dossier de sortie, jamais par requête ;
- l'**`index.html`** est mis en cache en production (relu en développement, où la fraîcheur prime) ;
- l'**état** du superviseur est un instantané figé, remplacé à chaque changement : le relais
  `/_vite/` le lit à chaque requête sans rien allouer (`ViteProcessSupervisor.status()`,
  `ViteProcessSupervisor.ts#ViteProcessSupervisor.status`).

La preuve de vie coûte un message par le canal de l'hôte toutes les trente secondes par famille —
aucune requête réseau. Elle est désactivable (`healthCheckIntervalMs: 0`), au prix de la détection
d'un Vite gelé. Et l'hôte ne charge que le protocole dont il a besoin (`nodefony/held`) : il démarre
sans payer le chargement du framework entier.

## 📡 Observabilité — Studio et CLI

En ligne de commande, `nodefony frontend:status` donne l'état, le point d'écoute réel, le pid et les
entrées servies ; `-j` produit le même contenu en JSON, exploitable par un script.

Côté data plane, le module enregistre son producteur au démarrage
(`createFrontendAdminApi()`, `FrontendAdminApi.ts#createFrontendAdminApi`) :

| Route                             | Contenu                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /nodefony/frontend/api/vite` | État du superviseur : instance principale, toutes les familles, versions résolues du framework UI et de Vite. |

La réponse dit `available: true` dès qu'une instance est prête — c'est le signal « rechargement à
chaud actif ». Hors développement elle répond quand même, avec un état `idle` et aucun pid :
l'interface en déduit que l'UI vient des bundles compilés. La lecture ne lève **jamais**.

En développement, deux surfaces de plus : la **barre de débogage** injectée automatiquement dans
toute page front affiche le framework, l'origine Vite et un compteur de rechargements à chaud ; et la
**checklist de démarrage** affiche une ligne par bundle servi, avec l'URL à ouvrir — Vite terminant
sa compilation après le reste du kernel, le service émet deux événements dédiés pour que cette ligne
apparaisse avant le « prêt ».

## ⚠️ Pièges

<!-- prettier-ignore -->
| Symptôme | Cause | Correction |
| --- | --- | --- |
| `Unexpected token '<'` sur un `fetch` | la page est ouverte sur le port de Vite, qui répond son repli SPA | ouvrir la page par Nodefony — c'est elle qui appelle l'API sur sa propre origine |
| Le service `frontend` est introuvable au `onKernelBoot` | ordre de chargement des modules | placer `@nodefony/frontend` **avant** ses consommateurs dans `modules` |
| L'entrée n'apparaît pas dans le superviseur | `registerEntry` appelé après `onKernelReady` | enregistrer dans `onKernelBoot`, jamais plus tard |
| `@vitejs/plugin-react can't detect preamble` | le préambule React n'est pas dans la page | rendre via `renderTags`/`renderDocument`, qui l'injectent |
| Page blanche + « Invalid hook call » | deux copies de React dans la page (deux `node_modules`) | comportement couvert par `resolve.dedupe` ; purger le pré-empaquetage de Vite |
| Deux modules affichent la **même** interface | racines identiques et URL relatives | comportement couvert : hors de la racine Vite, l'entrée est servie par chemin absolu `/@fs/…` |
| Vite écoute sur un autre port que `devPort` | port occupé ⇒ reprise sur le suivant | lire le port **réel** dans `frontend:status`, jamais la configuration |
| `ports A à B tous occupés` au démarrage d'une famille | tout son bloc de ports est pris | libérer un port, ou déplacer `devPort` |
| `no frontend entries declared` au démarrage | aucun module n'a appelé `registerEntry` | normal si tu n'as pas d'interface ; sinon voir les deux lignes ci-dessus |
| `max restarts reached` | Vite plante en boucle | lire les lignes `[vite]` du journal — l'erreur est dans ton code front |
| Le navigateur alerte sur le certificat | certificat de développement auto-signé, sans autorité installée sur l'appareil | l'accepter **une** fois — page, modules et socket partagent ce certificat ; ou installer l'autorité racine de développement |
| Connexion refusée depuis un téléphone | en développement, l'application n'écoute que la boucle locale | `NF_BIND_ALL=true` — voir [Hors de la boucle locale](#-hors-de-la-boucle-locale--téléphone-conteneur-réseau) |
| `421 Misdirected Request` depuis un autre appareil | `domainCheck` actif, et cet hôte absent de `trustedHosts` | ajouter l'IP ou le nom à `trustedHosts` du module HTTP |
| Page blanche sur un appareil ancien (TV, vieux Safari) | le client cible ES2022 | `@vitejs/plugin-legacy` côté application — voir [Compatibilité](../../../../../docs/guides/compatibilite.md#navigateurs--la-cible-du-client) |
| `Refused to load the script` (politique de sécurité) | page rendue avant que Vite soit prêt : le fragment de développement n'est pas encore déclaré | recharger une fois Vite prêt ; vérifier que le nonce est bien propagé |
| Commentaire `prod manifest missing` dans la page | les bundles n'ont pas été construits, et Vite n'était pas là pour le faire au démarrage | `npm run build` (ou `npx nodefony frontend:build`) puis **recharge la page** — l'absence de manifeste n'est jamais mise en cache (`loadManifest()`, `TemplateHelper.ts#TemplateHelper.loadManifest`), le serveur voit le build sans redémarrer |
| Les assets répondent 404 en production | le serveur statique est absent ou le préfixe ne correspond pas | vérifier le montage journalisé au démarrage, et `publicPath` |
| Après un `frontend:build` lancé serveur démarré, la page demande des fichiers en 404 | un manifeste TROUVÉ est gardé pour toute la vie du processus (`loadManifest()`, `TemplateHelper.ts#TemplateHelper.loadManifest`), et le build vide le dossier de sortie : la page désigne des fichiers effacés | redémarrer après tout build en production ; en déploiement réel, le build se fait à l'image, avant le démarrage |
| Après un redéploiement, un onglet resté ouvert casse au changement d'écran (`Failed to fetch dynamically imported module`) | il demande les morceaux de la génération précédente, dont les noms hachés n'existent plus | écouter l'événement `vite:preloadError` et recharger la page **une** fois, avec une garde anti-boucle — ce que fait la console d'administration (`staleChunk.ts#lazyRoute`) |
| Un import hors du dossier front est refusé par Vite (403) | le serveur de développement n'ouvre que le dossier de l'application, la racine de chaque entrée et la barre de débogage (`ViteConfigGenerator.toMjs()`, `ViteConfigGenerator.ts#ViteConfigGenerator.toMjs`) | placer la ressource sous l'une de ces racines |
| F5 sur une page profonde de l'application rend 404 | aucune route serveur ne rend la page pour ce chemin | une route de repli — voir [Une route profonde, et la touche F5](#une-route-profonde-et-la-touche-f5) |
| Un module à interface est invisible de `listEntries()` | il est en mode `static` — il n'appelle jamais `registerEntry` | attendu ; regarder la molette `ui` et le mode journalisé au démarrage |
| Modifications du front sans effet | `vite.config.generated.mjs` édité à la main | ne jamais l'éditer : il est régénéré à chaque démarrage |
| Angular recharge la page entière au lieu du composant | son greffon ne fait pas de remplacement à chaud | attendu — c'est le comportement du greffon Angular |

## 🧪 Tests et couverture

Les compteurs exacts sont régénérés depuis vitest et vivent dans la carte de l'aperçu — jamais figés
dans ce texte.

| Type                      | Où                                                | Ce qui est prouvé                                                        |
| ------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------ |
| Unitaire — génération     | `tests/unit/ViteConfigGenerator.test.ts`          | la configuration écrite : proxy, base absolue, HTTPS, greffons, entrées  |
| Unitaire — build          | `tests/unit/ViteBuilder.test.ts`                  | la base de production dérivée de `publicPath` et `assetBaseUrl`          |
| Unitaire — isolation      | `tests/unit/isolationGroups.test.ts`              | familles, ordre déterministe, blocs de ports disjoints                   |
| Unitaire — hôte           | `tests/unit/viteHost.test.ts`                     | spécification reçue, journal, sonde de port, remparts imposés à Vite     |
| Intégration — superviseur | `tests/integration/ViteProcessSupervisor.test.ts` | vrai hôte, vraie Vite : arrêt, décalage de port, relance, config intacte |
| Intégration — build       | `tests/integration/frontend-build.test.ts`        | vrai `vite.build`, manifeste lu, document rendu                          |

```bash
cd src/packages/@nodefony/frontend
npm test                  # unitaires — rapides, sans processus externe
npm run test:integration  # lance de vrais processus Vite (quelques secondes)
npm run coverage          # couverture (vitest)
```

**Ce qui n'est volontairement pas mesuré.** L'intégration lance Vite dans un **processus séparé** :
ce code n'est jamais instrumenté par la couverture. Un pourcentage global bas sur ce module ne dit
donc rien de sa fiabilité — c'est un artefact de mesure, pas une dette. Ce qui est mesurable est le
générateur de configuration, fonction pure, couvert intégralement.

**Ce qui manque.** Pas de banc de charge dédié : le module n'est pas sur le chemin d'une requête (son
coût par requête est structurellement nul), et le budget mémoire du pipeline est gardé ailleurs.
Le rendu du navigateur n'est pas testé automatiquement — la vérification passe par la transformation
Vite en ligne de commande, jamais par un navigateur sans affichage.

## 🔗 Pour aller plus loin

- ⬆️ **Retour** : [Toute la documentation](../../../../../docs/index.md) ·
  [Démarrer avec Nodefony](../../../../../docs/demarrer.md)
- 📗 **Guide pas à pas** :
  [créer un module avec une interface React](../../../../../docs/guides/frontend-react.md)
- 🖥️ **Le premier consommateur** : [`@nodefony/studio`](../../studio/docs/index.md) — l'administration
  du framework, servie par ce module en développement et par ses assets pré-construits ailleurs.
- 🔌 **La couche en dessous** : [`@nodefony/http`](../../http/docs/index.md) — serveur statique,
  certificats partagés, molette de livraison de l'interface.
- 🧭 **Le rendu des pages** : [`@nodefony/framework`](../../framework/docs/index.md) — contrôleurs,
  vues Eta et les helpers `frontendTags`/`frontendDocument`.
- 🔐 **La politique de sécurité** : [`@nodefony/security`](../../security/docs/index.md) — le pare-feu
  qui compose l'en-tête CSP à partir des origines déclarées ici.
- 🏗️ **Comment tout est construit** :
  [build et empaquetage](../../../../../docs/architecture/build-bundling.md) ·
  [vue d'ensemble du framework](../../../../../docs/architecture/vue-ensemble.md)
- 📖 [Lexique général](../../../../../docs/lexique.md) du framework.
