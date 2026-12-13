{
  "compilerOptions": {
    "target": "ES2024",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    // ESNext (pas le défaut du target) : les déclarations des paquets
    // nodefony exposent des APIs ES2025+ (RegExp.escape…) — même choix que
    // les tsconfigs du framework. En mode --link comme depuis npm, l'app lit
    // les `.d.ts` publiés (condition `types`), jamais les sources du checkout.
    "lib": ["ESNext", "DOM", "DOM.Iterable"],
<% if (it.front) { %>    // `vite/client` déclare ce que Vite sait importer et que TypeScript ignore :
    // les feuilles de style, les images, `import.meta.env`. Sans lui, un
    // `import "./styles.css"` fait échouer `npm run typecheck` (TS2882) alors
    // que la page se construit et s'affiche parfaitement.
    "types": ["node", "vite/client"],
<% } else { %>    "types": ["node"],
<% } %>
    "rootDir": "./",
    "outDir": "./dist",
    "strict": true,
    "noImplicitReturns": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    // `tableau[i]` et `objet[clé]` sont typés `T | undefined` : la garde
    // `if (tableau[i])` est alors JUSTE, et la règle de lint
    // `no-unnecessary-condition` (nodefony.oxlintrc.json) cesse de la refuser.
    "noUncheckedIndexedAccess": true,
    "experimentalDecorators": true,
    // Nodefony ne lit aucun type émis : une dépendance se nomme par
    // `@Inject("nom")`. Repasser à `true` seulement si une bibliothèque tierce
    // lit les métadonnées `design:*` (class-validator, TypeORM…).
    "emitDecoratorMetadata": false,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "forceConsistentCasingInFileNames": true,
<% if (it.frontend === "react") { %>    "jsx": "react-jsx",
<% } %>    "noEmit": true
  },
  "include": [
    "index.ts",
    "env.ts",
    "nodefony.config.ts",
    "rolldown.config.ts",
    "vitest.config.ts",
    "nodefony/**/*.ts",
<% if (it.frontend === "react") { %>    "frontend/src/**/*",
<% } %><% if (it.frontend === "vue" || it.frontend === "angular" || it.frontend === "svelte") { %>    "frontend/src/**/*.ts",
<% } %>    "tests/**/*.ts"
  ],
<% if (it.frontend === "angular") { %>  // tsgo checke le TS du front ; les TEMPLATES Angular, `ngc` les contrôle
  // dans `npm run typecheck` (frontend/tsconfig.app.json, strictTemplates).
<% } %><% if (it.frontend === "vue") { %>  // tsgo checke le TS du front (main.ts + shim env.d.ts) ; l'INTÉRIEUR des SFC
  // .vue, `vue-tsc` le contrôle dans `npm run typecheck`.
<% } %><% if (it.frontend === "svelte") { %>  // tsgo checke le TS du front (main.ts + shim env.d.ts) ; l'INTÉRIEUR des
  // .svelte, `svelte-check` le contrôle dans `npm run typecheck`.
<% } %>  "exclude": ["node_modules", "dist"]
}
