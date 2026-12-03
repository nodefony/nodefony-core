{
  "compilerOptions": {
    "target": "ES2024",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ESNext", "DOM", "DOM.Iterable"],
    "types": ["node"],
    "rootDir": "./",
    "outDir": "./dist",
    "strict": true,
    "noImplicitReturns": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "noUncheckedIndexedAccess": true,
<% if (it.repo) { %>    "exactOptionalPropertyTypes": true,
    "isolatedModules": true,
    "noUncheckedSideEffectImports": true,
    "allowUnreachableCode": false,
    "allowUnusedLabels": false,
<% } %>    "experimentalDecorators": true,
    "emitDecoratorMetadata": false,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "forceConsistentCasingInFileNames": true,
<% if (it.frontend === "react") { %>    "jsx": "react-jsx",
<% } %><% if (it.publishable) { %>    "customConditions": ["nodefony-source"],
    "stripInternal": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "declaration": true,
    "declarationDir": "./dist/types"
<% } else { %>    "noEmit": true
<% } %>  },
  "include": [
    "index.ts",
    "rolldown.config.ts",
<% if (!it.publishable && !it.repo) { %>    "vitest.config.ts",
<% } %>    "nodefony/**/*.ts"<% if (it.frontend === "react") { %>,
    "frontend/src/**/*"<% } %><% if (it.frontend === "vue" || it.frontend === "angular" || it.frontend === "svelte") { %>,
    "frontend/src/**/*.ts"<% } %><% if (!it.publishable) { %>,
    "tests/**/*.ts"<% } %>
  ],
<% if (it.publishable) { %>  "exclude": [
    "node_modules",
    "dist",
    "tests/**",
    "**/*.test.ts",
    "vitest.config.ts"
  ]
<% } else { %>  "exclude": ["node_modules", "dist"]
<% } %>}
