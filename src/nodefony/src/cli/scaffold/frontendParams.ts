/** Ce que le générateur sait de chaque moteur front : versions, liaison cliente, badge. */
import type { TFrontendChoice } from "./spec";
import { pick } from "./versions";

/**
 * La porte cliente que le paquet `nodefony` ouvre pour UN moteur front.
 *
 * Le différenciateur du framework — un client temps réel isomorphe, une liaison
 * par moteur — n'existe pour un agent que s'il est NOMMÉ dans le guide livré
 * avec l'application. Tant qu'une seule liaison y était écrite en dur, une
 * application Svelte recevait une documentation qui parlait de React : l'agent
 * réécrivait un client WebSocket à la main faute de savoir que le sien existait.
 *
 * Ces trois champs sont donc lus au RENDU du guide, jamais recopiés dans un
 * gabarit : ajouter un moteur à {@link FRONTEND_PARAMS} suffit à le faire
 * apparaître, et le test qui l'exige tombe si le fragment d'exemple manque.
 */
export interface IFrontendClientPort {
  /** Subpath à importer — `nodefony/react`, `nodefony/svelte`… */
  subpath: string;
  /** Page livrée dans `node_modules/nodefony/docs/` qui la documente. */
  doc: string;
  /**
   * Paquet npm qui SIGNE ce moteur dans le manifeste d'une application.
   *
   * Sert à la régénération (`create module`), qui ne reçoit aucune réponse :
   * le moteur s'y CONSTATE dans les dépendances, il ne se déduit pas d'un
   * choix que personne n'a rejoué.
   */
  marker: string;
  /**
   * Greffon Vite qui COMPILE ce moteur — ce que l'application emploie vraiment.
   *
   * Le marqueur seul ne départage pas : un `react` installé pour éprouver un
   * Web Component dans une application Svelte faisait prendre celle-ci pour une
   * application React (#1129). Le paquet d'un moteur peut servir un banc ; son
   * greffon ne sert qu'à construire son front. Présent dans `devDeps` (test).
   */
  compiler: string;
}

/**
 * Badge d'un front sur l'accueil de développement : son nom, sa couleur de
 * marque et son logo (tracé simple-icons, CC0), et de quoi lire sa version À
 * L'EXÉCUTION — une version recopiée ici mentirait dès la mise à jour.
 */
interface IFrontendBadge {
  name: string;
  color: string;
  /** Import qui fournit la version du moteur, rendu tel quel dans `devHome.ts`. */
  versionImport: string;
  /** Expression qui la lit (`version`, `VERSION.full`). */
  versionExpr: string;
  /** Tracé SVG (viewBox 0 0 24 24). */
  logo: string;
}

/**
 * Paramètres frontend par framework — type registerEntry, entry, nœud de
 * montage, ET les dépendances npm (SOURCE UNIQUE : consommée par le
 * `package.json.tpl` de `create app` ET par `create front` qui les ajoute au
 * package.json d'une cible existante — une version ne vit qu'ici).
 *
 * ⚠️ **Le framework front lui-même est une devDependency, et `deps` est vide.**
 * Le test qui tranche est le même que pour la toolchain : *le paquet est-il
 * importé au RUNTIME du serveur ?* Ici non — aucun fichier hors `frontend/`
 * n'importe `react`/`vue`/`@angular/*` : Vite les inline dans le bundle
 * navigateur, et c'est ce bundle que la production sert. Les déclarer en
 * `dependencies` les faisait survivre au `npm prune --omit=dev` de l'image et
 * embarquer un framework entier que rien ne charge (mesuré ailleurs : 26,6 Mo
 * pour `vue` seul, y compris dans une app React).
 *
 * L'ordre du `Dockerfile` généré est ce qui rend la bascule sûre :
 * `RUN npm run build && npm prune --omit=dev` — le build les a quand il en a
 * besoin, le prune les retire ensuite. Toute recette qui élaguerait AVANT de
 * construire casserait, et c'est vrai de n'importe quelle devDependency.
 *
 * `deps` reste dans le contrat : le jour où un rendu côté serveur importera
 * vraiment le framework, c'est là que la déclaration devra revenir.
 */
export const FRONTEND_PARAMS: Record<
  Exclude<TFrontendChoice, "none">,
  {
    type: string;
    entry: string;
    /** Ce que le `tsconfig` de la cible inclut pour que le typecheck VOIE le front. */
    tsInclude: string;
    /** L'option `jsx` exigée par le moteur, ou `null`. */
    tsJsx: string | null;
    /**
     * Commande qui contrôle l'INTÉRIEUR des composants, enchaînée après `tsgo`
     * dans le script `typecheck` de la cible (`create app` ET `create front`).
     * `tsgo` ne lit que les `.ts` : sans elle, une faute de type dans un `.vue`,
     * un `.svelte` ou un gabarit Angular ne sortait qu'à l'écran. `null` quand
     * `tsgo` voit déjà tout (React : le composant EST un `.tsx`).
     *
     * Chemins relatifs à la cible : un script npm s'exécute dans le dossier de
     * son `package.json`, application comme module local.
     */
    componentTypecheck: string | null;
    /**
     * Greffon Prettier sans lequel le formateur ne LIT PAS les composants du
     * moteur, ou `null` quand Prettier les lit seul (`.tsx`, `.vue`). Posé en
     * dépendance (`devDeps`) ET déclaré dans `.prettierrc.json` (`plugins`) —
     * Prettier 3 ne charge aucun greffon de lui-même : installé sans être
     * déclaré, il ne sert à rien, et `format:check` passe sans regarder.
     */
    prettierPlugin: string | null;
    mountNode: string;
    deps: Record<string, string>;
    devDeps: Record<string, string>;
    client: IFrontendClientPort;
    /** Le fichier de la page d'accueil, relatif à la cible — nommé par l'accueil (« C'est ta page »). */
    pageFile: string;
    /** Badge du front sur l'accueil de développement (`devHome.ts`). */
    badge: IFrontendBadge;
  }
> = {
  react: {
    type: "react19",
    entry: "./frontend/src/main.tsx",
    tsInclude: "frontend/src/**/*",
    tsJsx: "react-jsx",
    componentTypecheck: null,
    prettierPlugin: null,
    mountNode: '<div id="root"></div>',
    deps: {},
    devDeps: pick(
      "react",
      "react-dom",
      "vite",
      "@vitejs/plugin-react",
      "@types/react",
      "@types/react-dom",
    ),
    client: {
      subpath: "nodefony/react",
      doc: "react-hooks.md",
      marker: "react",
      compiler: "@vitejs/plugin-react",
    },
    pageFile: "frontend/src/App.tsx",
    badge: {
      name: "React",
      color: "#61dafb",
      versionImport: 'import { version } from "react";',
      versionExpr: "version",
      logo: "M14.23 12.004a2.236 2.236 0 0 1-2.235 2.236 2.236 2.236 0 0 1-2.236-2.236 2.236 2.236 0 0 1 2.235-2.236 2.236 2.236 0 0 1 2.236 2.236zm2.648-10.69c-1.346 0-3.107.96-4.888 2.622-1.78-1.653-3.542-2.602-4.887-2.602-.41 0-.783.093-1.106.278-1.375.793-1.683 3.264-.973 6.365C1.98 8.917 0 10.42 0 12.004c0 1.59 1.99 3.097 5.043 4.03-.704 3.113-.39 5.588.988 6.38.32.187.69.275 1.102.275 1.345 0 3.107-.96 4.888-2.624 1.78 1.654 3.542 2.603 4.887 2.603.41 0 .783-.09 1.106-.275 1.374-.792 1.683-3.263.973-6.365C22.02 15.096 24 13.59 24 12.004c0-1.59-1.99-3.097-5.043-4.032.704-3.11.39-5.587-.988-6.38-.318-.184-.688-.277-1.092-.278zm-.005 1.09v.006c.225 0 .406.044.558.127.666.382.955 1.835.73 3.704-.054.46-.142.945-.25 1.44-.96-.236-2.006-.417-3.107-.534-.66-.905-1.345-1.727-2.035-2.447 1.592-1.48 3.087-2.292 4.105-2.295zm-9.77.02c1.012 0 2.514.808 4.11 2.28-.686.72-1.37 1.537-2.02 2.442-1.107.117-2.154.298-3.113.538-.112-.49-.195-.964-.254-1.42-.23-1.868.054-3.32.714-3.707.19-.09.4-.127.563-.132zm4.882 3.05c.455.468.91.992 1.36 1.564-.44-.02-.89-.034-1.345-.034-.46 0-.915.01-1.36.034.44-.572.895-1.096 1.345-1.565zM12 8.1c.74 0 1.477.034 2.202.093.406.582.802 1.203 1.183 1.86.372.64.71 1.29 1.018 1.946-.308.655-.646 1.31-1.013 1.95-.38.66-.773 1.288-1.18 1.87-.728.063-1.466.098-2.21.098-.74 0-1.477-.035-2.202-.093-.406-.582-.802-1.204-1.183-1.86-.372-.64-.71-1.29-1.018-1.946.303-.657.646-1.313 1.013-1.954.38-.66.773-1.286 1.18-1.868.728-.064 1.466-.098 2.21-.098zm-3.635.254c-.24.377-.48.763-.704 1.16-.225.39-.435.782-.635 1.174-.265-.656-.49-1.31-.676-1.947.64-.15 1.315-.283 2.015-.386zm7.26 0c.695.103 1.365.23 2.006.387-.18.632-.405 1.282-.66 1.933-.2-.39-.41-.783-.64-1.174-.225-.392-.465-.774-.705-1.146zm3.063.675c.484.15.944.317 1.375.498 1.732.74 2.852 1.708 2.852 2.476-.005.768-1.125 1.74-2.857 2.475-.42.18-.88.342-1.355.493-.28-.958-.646-1.956-1.1-2.98.45-1.017.81-2.01 1.085-2.964zm-13.395.004c.278.96.645 1.957 1.1 2.98-.45 1.017-.812 2.01-1.086 2.964-.484-.15-.944-.318-1.37-.5-1.732-.737-2.852-1.706-2.852-2.474 0-.768 1.12-1.742 2.852-2.476.42-.18.88-.342 1.356-.494zm11.678 4.28c.265.657.49 1.312.676 1.948-.64.157-1.316.29-2.016.39.24-.375.48-.762.705-1.158.225-.39.435-.788.636-1.18zm-9.945.02c.2.392.41.783.64 1.175.23.39.465.772.705 1.143-.695-.102-1.365-.23-2.006-.386.18-.63.406-1.282.66-1.933zM17.92 16.32c.112.493.2.968.254 1.423.23 1.868-.054 3.32-.714 3.708-.147.09-.338.128-.563.128-1.012 0-2.514-.807-4.11-2.28.686-.72 1.37-1.536 2.02-2.44 1.107-.118 2.154-.3 3.113-.54zm-11.83.01c.96.234 2.006.415 3.107.532.66.905 1.345 1.727 2.035 2.446-1.595 1.483-3.092 2.295-4.11 2.295-.22-.005-.406-.05-.553-.132-.666-.38-.955-1.834-.73-3.703.054-.46.142-.944.25-1.438zm4.56.64c.44.02.89.034 1.345.034.46 0 .915-.01 1.36-.034-.44.572-.895 1.095-1.345 1.565-.455-.47-.91-.993-1.36-1.565z",
    },
  },
  vue: {
    type: "vue3",
    entry: "./frontend/src/main.ts",
    tsInclude: "frontend/src/**/*.ts",
    tsJsx: null,
    componentTypecheck: "vue-tsc --noEmit -p tsconfig.json",
    prettierPlugin: null,
    mountNode: '<div id="app"></div>',
    deps: {},
    devDeps: pick("vue", "vite", "@vitejs/plugin-vue", "vue-tsc"),
    client: {
      subpath: "nodefony/vue",
      doc: "vue-composables.md",
      marker: "vue",
      compiler: "@vitejs/plugin-vue",
    },
    pageFile: "frontend/src/App.vue",
    badge: {
      name: "Vue",
      color: "#4fc08d",
      versionImport: 'import { version } from "vue";',
      versionExpr: "version",
      logo: "M24,1.61H14.06L12,5.16,9.94,1.61H0L12,22.39ZM12,14.08,5.16,2.23H9.59L12,6.41l2.41-4.18h4.43Z",
    },
  },
  angular: {
    type: "angular",
    entry: "./frontend/src/main.ts",
    tsInclude: "frontend/src/**/*.ts",
    tsJsx: null,
    // Le greffon Vite ne contrôle pas les gabarits par défaut : `ngc` les lit
    // sous le `strictTemplates` de `frontend/tsconfig.app.json`, sans rien
    // écrire. Il vient de `@angular/compiler-cli`, déjà déclaré ci-dessous.
    componentTypecheck: "ngc -p frontend/tsconfig.app.json --noEmit",
    prettierPlugin: null,
    mountNode: "<app-root></app-root>",
    deps: {},
    devDeps: pick(
      "@angular/core",
      "@angular/common",
      "@angular/platform-browser",
      "vite",
      "@analogjs/vite-plugin-angular",
      "@angular/build",
      "@angular/compiler-cli",
    ),
    client: {
      subpath: "nodefony/angular",
      doc: "angular-services.md",
      marker: "@angular/core",
      compiler: "@analogjs/vite-plugin-angular",
    },
    pageFile: "frontend/src/app/app.component.ts",
    badge: {
      name: "Angular",
      color: "#dd0031",
      versionImport: 'import { VERSION } from "@angular/core";',
      versionExpr: "VERSION.full",
      logo: "M16.712 17.711H7.288l-1.204 2.916L12 24l5.916-3.373-1.204-2.916ZM14.692 0l7.832 16.855.814-12.856L14.692 0ZM9.308 0 .662 3.999l.814 12.856L9.308 0Zm-.405 13.93h6.198L12 6.396 8.903 13.93Z",
    },
  },
  svelte: {
    type: "svelte5",
    entry: "./frontend/src/main.ts",
    tsInclude: "frontend/src/**/*.ts",
    tsJsx: null,
    componentTypecheck: "svelte-check --tsconfig ./tsconfig.json",
    prettierPlugin: "prettier-plugin-svelte",
    mountNode: '<div id="app"></div>',
    deps: {},
    devDeps: pick(
      "svelte",
      "vite",
      "@sveltejs/vite-plugin-svelte",
      "svelte-check",
      "prettier-plugin-svelte",
    ),
    client: {
      subpath: "nodefony/svelte",
      doc: "svelte-reactivite.md",
      marker: "svelte",
      compiler: "@sveltejs/vite-plugin-svelte",
    },
    pageFile: "frontend/src/App.svelte",
    badge: {
      name: "Svelte",
      color: "#ff3e00",
      versionImport: 'import { version } from "svelte/package.json";',
      versionExpr: "version",
      logo: "M10.354 21.125a4.44 4.44 0 0 1-4.765-1.767 4.109 4.109 0 0 1-.703-3.107 3.898 3.898 0 0 1 .134-.522l.105-.321.287.21a7.21 7.21 0 0 0 2.186 1.092l.208.063-.02.208a1.253 1.253 0 0 0 .226.83 1.337 1.337 0 0 0 1.435.533 1.231 1.231 0 0 0 .343-.15l5.59-3.562a1.164 1.164 0 0 0 .524-.778 1.242 1.242 0 0 0-.211-.937 1.338 1.338 0 0 0-1.435-.533 1.23 1.23 0 0 0-.343.15l-2.133 1.36a4.078 4.078 0 0 1-1.135.499 4.44 4.44 0 0 1-4.765-1.766 4.108 4.108 0 0 1-.702-3.108 3.855 3.855 0 0 1 1.742-2.582l5.589-3.563a4.072 4.072 0 0 1 1.135-.499 4.44 4.44 0 0 1 4.765 1.767 4.109 4.109 0 0 1 .703 3.107 3.943 3.943 0 0 1-.134.522l-.105.321-.286-.21a7.204 7.204 0 0 0-2.187-1.093l-.208-.063.02-.207a1.255 1.255 0 0 0-.226-.831 1.337 1.337 0 0 0-1.435-.532 1.231 1.231 0 0 0-.343.15L8.62 9.368a1.162 1.162 0 0 0-.524.778 1.24 1.24 0 0 0 .211.937 1.338 1.338 0 0 0 1.435.533 1.235 1.235 0 0 0 .344-.151l2.132-1.36a4.067 4.067 0 0 1 1.135-.498 4.44 4.44 0 0 1 4.765 1.766 4.108 4.108 0 0 1 .702 3.108 3.857 3.857 0 0 1-1.742 2.583l-5.589 3.562a4.072 4.072 0 0 1-1.135.499m10.358-17.95C18.484-.015 14.082-.96 10.9 1.068L5.31 4.63a6.412 6.412 0 0 0-2.896 4.295 6.753 6.753 0 0 0 .666 4.336 6.43 6.43 0 0 0-.96 2.396 6.833 6.833 0 0 0 1.168 5.167c2.229 3.19 6.63 4.135 9.812 2.108l5.59-3.562a6.41 6.41 0 0 0 2.896-4.295 6.756 6.756 0 0 0-.665-4.336 6.429 6.429 0 0 0 .958-2.396 6.831 6.831 0 0 0-1.167-5.168Z",
    },
  },
};
