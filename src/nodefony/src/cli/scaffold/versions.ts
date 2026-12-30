/**
 * Catalogue UNIQUE des versions npm émises par les scaffolds (`create app`,
 * `create front`, lots suivants) — la SEULE table à toucher quand une dep
 * tierce bouge. Les paquets `nodefony`/`@nodefony/*` n'y figurent PAS : leurs
 * versions sont dynamiques (`it.nodefonyVersion` = la version du paquet qui
 * scaffolde) → une release du framework ne réécrit AUCUN template.
 *
 * Anti-dérive : `create.test.ts` compare ce catalogue aux versions RÉELLES du
 * monorepo (racine + core) — bumper une dep du repo sans répercuter ici fait
 * échouer le banc, jamais une divergence silencieuse.
 *
 * 🔴 Un PLANCHER n'est jamais une version de moins de 3 jours. L'application
 * générée pose une quarantaine npm de 3 jours (`.npmrc`), et bien des postes la
 * même : un plancher plus jeune n'a aucune version qui le satisfasse, et
 * `create app` échoue ce jour-là pour tout le monde. La plage garde un plancher
 * ancien — qui n'a pas de quarantaine reçoit quand même la dernière version.
 * `npm run deps:gate` le refuse, et calcule le plancher à poser.
 */
export const SCAFFOLD_VERSIONS: Record<string, string> = {
  // ── Backend / outillage (template package.json de l'app) ──
  zod: "^4.6.7",
  // Runtime des helpers TypeScript (`importHelpers`) — dépendance d'un paquet
  // PUBLIABLE : un module local d'application ne l'émet pas, son bundler inline.
  // Le code GÉNÉRÉ importe `drizzle-orm/<dialecte>-core` en direct (l'entité est
  // du Drizzle natif) : c'est donc une dépendance DE L'APPLICATION, pas seulement
  // du module ORM. Sans elle, la résolution ne tient que par le hissage npm des
  // dépendances transitives — qui n'a pas lieu quand les paquets nodefony sont
  // liés en `file:` (`--link`) : npm les installe dans le checkout, pas à la
  // racine de l'app, et le typecheck échoue sur un import introuvable.
  // Version ÉPINGLÉE comme dans le monorepo : en 0.x la mineure porte les
  // ruptures, et le repository dépend de comportements fins (cf `limit(-1)`).
  "drizzle-orm": "0.45.4",
  // ── Les trois pilotes de base, et pourquoi l'APPLICATION les déclare ──
  //
  // `@nodefony/drizzle` les porte en dépendance de pair OPTIONNELLE : la
  // bibliothèque sait parler aux trois et n'en impose aucun — une application
  // PostgreSQL n'a aucune raison de compiler un binaire natif SQLite, et
  // c'était pourtant le cas (161 Mo d'image, un `node-gyp` pour rien).
  //
  // Mais « optionnel pour la bibliothèque » ne veut pas dire « optionnel pour
  // l'app » — même raison que `@node-rs/argon2` ci-dessous : l'application, elle,
  // OUVRE une base, et une seule. Le scaffold pose donc le pilote du dialecte
  // CHOISI, et lui seul. Sans cette déclaration, npm n'avertit personne de son
  // absence et l'application meurt au premier accès.
  "better-sqlite3": "13.2.0",
  pg: "8.23.1",
  mysql2: "^3.27.0",
  // Pilote MongoDB, en dépendance de DÉVELOPPEMENT d'une application MongoDB :
  // seul le décor e2e l'importe, pour vider sa base avant la suite — Mongoose
  // n'a pas de `orm:reset`. Même version que celle de `@nodefony/mongoose`,
  // sinon npm en installe deux et la suite parle à un autre client que l'app.
  mongodb: "7.10.1",
  // L'outil qui ÉCRIT les migrations, piloté par `nodefony orm:generate`. Aucun
  // code ne l'importe : c'est une dépendance de DÉVELOPPEMENT, et elle n'a rien
  // à faire dans une image de production, qui APPLIQUE des migrations déjà
  // écrites. Épinglée pour la même raison que `drizzle-orm` : en 0.x la mineure
  // porte les ruptures, et le format du journal qu'il écrit est lu par
  // l'applicateur du framework.
  "drizzle-kit": "0.31.11",
  // 🔴 Pas une dépendance de l'application : la cible d'un `overrides`.
  // `drizzle-kit` traîne `@esbuild-kit/esm-loader`, DÉPRÉCIÉ (fusionné dans
  // `tsx`) et épinglé sur `esbuild ~0.18.20` — la branche où le serveur de
  // développement accepte les requêtes de n'importe quel site. Résultat : une
  // application FRAÎCHEMENT générée annonce quatre vulnérabilités à sa première
  // installation, sans une ligne d'explication, et c'est sa première impression.
  // Le paquet n'est JAMAIS chargé — `drizzle-kit` a migré vers `tsx`, son
  // binaire charge `tsx/dist/…` et `@esbuild-kit` ne subsiste que dans son
  // manifeste. Remonter esbuild dans cette seule branche fait tomber les quatre
  // sans toucher aux esbuild sains des autres outils. À retirer le jour où
  // `drizzle-kit` cesse de déclarer ce résidu.
  esbuild: "^0.28.2",
  // Le binding natif du hachage de mots de passe. `@nodefony/user` le déclare
  // en peerDependency OPTIONNELLE — et il a raison : son code l'importe
  // dynamiquement, une app qui ne hache jamais rien n'en a pas besoin. Mais le
  // DÉFAUT du framework est `argon2id` (RFC 9106) et le provisionnement seede
  // un compte au boot : l'application, elle, en a toujours besoin. « Optionnel
  // pour la bibliothèque » ne veut pas dire « optionnel pour l'app ».
  // Sans cette ligne, une application fraîchement générée démarre en
  // développement et MEURT en production — `Cannot find package
  // '@node-rs/argon2'`, échec critique du boot, sur le chemin par défaut.
  "@node-rs/argon2": "^2.2.2",
  "@types/node": "^26.6.12",
  "@typescript/native-preview": "^7.0.0-dev.20260707.2",
  oxlint: "^1.100.0",
  // Les règles TYPÉES d'oxlint (`typeAware` du gabarit `.oxlintrc.json`) :
  // sans ce paquet, `npm run lint` sort en erreur « Failed to find tsgolint ».
  // Plage TILDE, pas caret : la 7.1.2000 prête à un membre REDÉCLARÉ la
  // dépréciation de son membre de base (oxc-project/tsgolint#1616). Avec le
  // `code` que Nodefony ajoute, déprécié, à `Error`, toute lecture de `.code`
  // sur une erreur qui le redéclare (`ConnectError`, une interface `ICoded…`)
  // devenait rouge, et une application neuve échouait à son propre lint (#1332).
  // Repasser en caret quand une 7.1 corrigée est publiée.
  "oxlint-tsgolint": "~7.1.2000",
  prettier: "^3.10.3",
  rolldown: "^1.6.0",
  typescript: "^6.0.3",
  vitest: "^5.1.2",
  // Mesure de couverture. DÉCLARÉE, et non installée à la demande par un script
  // `coverage:setup` : elle pèse 60 Ko, quand playwright et lighthouse — eux
  // restés à la demande — pèsent 5 et 21 Mo. Un installateur pour 60 Ko est une
  // entrée de plus dans un `package.json` que personne ne lit jusqu'au bout.
  "@vitest/coverage-v8": "^5.1.2",
  // ── gRPC — la carte gRPC de la démo (`create app --demo`) ; le générateur
  // `create controller --kind grpc` (#764) lira la même table ──
  //
  // Paires EXACTES, jamais des plages : `connect-node` exige `connect` à la
  // même version, et le code GÉNÉRÉ commité exige `@bufbuild/protobuf` à la
  // version du greffon qui l'a produit (`protoc-gen-es` 2.17.0). Une plage
  // laisserait npm installer une paire qui ne se parle plus. Le générateur
  // `buf` n'y figure pas : le code est généré dans le dépôt, jamais chez
  // l'utilisateur.
  "@connectrpc/connect": "2.4.2",
  "@connectrpc/connect-node": "2.4.2",
  "@bufbuild/protobuf": "2.17.0",
  // ── Frontend (consommées par FRONTEND_PARAMS) ──
  vite: "^8.4.6",
  react: "^19.3.1",
  "react-dom": "^19.3.1",
  "@vitejs/plugin-react": "^6.4.0",
  "@types/react": "^19.3.4",
  "@types/react-dom": "^19.3.0",
  // La scène 3D du jeu Prisme de la démo (`create app --demo`) : chargée à la
  // demande sur sa seule page, jamais par le framework.
  three: "^0.188.0",
  "@types/three": "^0.188.0",
  // Le chat de la démo : coloration du code (BSD-3) et formules (MIT), chargées
  // par `import()` au premier bloc qui en a besoin.
  "highlight.js": "^11.13.0",
  katex: "^0.19.5",
  vue: "^3.5.48",
  "@vitejs/plugin-vue": "^6.1.2",
  svelte: "^5.63.1",
  "@sveltejs/vite-plugin-svelte": "^7.4.0",
  // Contrôle de l'INTÉRIEUR des composants, enchaîné par le script `typecheck`
  // (`FRONTEND_PARAMS.componentTypecheck`) : `tsgo` ne lit ni un `.vue` ni un
  // `.svelte`. Tous deux chargent le paquet `typescript`, que l'application
  // déclare déjà — pairs `typescript >=5` et `^5 || ^6`.
  "vue-tsc": "^3.4.5",
  "svelte-check": "^4.8.2",
  // Prettier 3 ne lit un `.svelte` qu'avec ce greffon, DÉCLARÉ dans la config
  // (`plugins`) : sans lui, `format:check` passait sans regarder les composants.
  "prettier-plugin-svelte": "^4.2.0",
  // 🔴 Angular BORNÉ à la mineure (tilde, pas caret) : le plugin Vite
  // d'analogjs dépend d'API PRIVÉES de `@angular/build`. La 22.2 a cessé de
  // faire hériter `SourceFileCache` de `Map` : avec analogjs ≤ 2.7.2, le
  // serveur Vite d'un front Angular mourait au démarrage sur « cache.has is not
  // a function » (analogjs 2.7.4 passe un vrai `Map` à `augmentHostWithCaching`).
  // Un caret laisserait une application générée tirer la mineure suivante
  // avant qu'analogjs l'ait suivie. Monter les deux ENSEMBLE, et prouver par
  // `frontend-families.test.ts` sur le serveur de développement.
  "@angular/core": "~22.3.4",
  "@angular/common": "~22.3.4",
  "@angular/platform-browser": "~22.3.4",
  "@analogjs/vite-plugin-angular": "^3.2.1",
  "@angular/build": "~22.3.2",
  "@angular/compiler-cli": "~22.3.4",
};

/**
 * Version d'un paquet du catalogue — lève si le paquet n'y figure pas.
 *
 * @param name - nom npm du paquet
 * @returns la plage de version épinglée
 * @throws Si le catalogue ne connaît pas ce paquet.
 */
export function versionOf(name: string): string {
  const v = SCAFFOLD_VERSIONS[name];
  if (!v) {
    throw new Error(`version absente du catalogue scaffold : ${name}`);
  }
  return v;
}

/** Sous-ensemble du catalogue (helper des tables par framework). */
export function pick(...names: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of names) {
    out[n] = versionOf(n);
  }
  return out;
}

/**
 * Plage par laquelle un module local déclare un paquet du framework en
 * `peerDependencies` : `^<version du scaffolder>`, jamais `*`.
 *
 * `*` ne couvre AUCUNE préversion (semver : « any non-prerelease version
 * satisfies ») : pendant une bêta, la peer refusait le `nodefony` de
 * l'application. npm passait par le hissage ; pnpm, qui résout chaque paquet
 * du workspace pour son compte, installait le dernier STABLE du registre —
 * l'ancien Nodefony 7 en JavaScript. `^10.0.0-beta.1` couvre les bêtas
 * suivantes ET la 10.x stable : la même majeure que l'application.
 *
 * @param nodefonyVersion - version du paquet `nodefony` qui scaffolde
 * @returns la plage à écrire dans le `package.json` du module
 */
export function frameworkPeerRange(nodefonyVersion: string): string {
  return `^${nodefonyVersion}`;
}
